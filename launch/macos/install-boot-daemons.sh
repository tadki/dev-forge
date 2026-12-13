#!/bin/bash
# SEE-1741 — install (or roll back) system LaunchDaemons so the Mac toolchain
# (PostgreSQL@17:5435, Ollama, grepai watcher) starts at BOOT — after the FileVault
# disk unlock, before any GUI login — running as user 'jerry'. FileVault stays on.
#
#   bash install-boot-daemons.sh install    # one-time swap (stack restarts once)
#   bash install-boot-daemons.sh rollback   # restore the login-only user agents
#
# Run as the 'jerry' user (needs sudo). The swap briefly restarts Postgres@5435,
# Ollama and the grepai watcher — the grepai user agent is parked so it cannot come
# back at login and race the system daemon (two writers would corrupt the index).
set -euo pipefail
STAGE="$(cd "$(dirname "$0")" && pwd)"
AG="$HOME/Library/LaunchAgents"
DAEMONS="dev.local.postgresql-17 dev.local.ollama dev.local.grepai-watch-seed"
USER_AGENTS="homebrew.mxcl.ollama homebrew.mxcl.postgresql@17 com.litellm.grepai-watch-seed"
PG_ISREADY=/opt/homebrew/opt/postgresql@17/bin/pg_isready
ts="$(date +%s)"

do_install() {
    echo "== 1) stop login-only user agents (they would race the new system daemons) =="
    /opt/homebrew/bin/brew services stop ollama 2>/dev/null || true
    /opt/homebrew/bin/brew services stop postgresql@17 2>/dev/null || true
    launchctl bootout "gui/$(id -u)/com.litellm.grepai-watch-seed" 2>/dev/null || true
    for f in $USER_AGENTS; do
        if [ -f "$AG/$f.plist" ]; then
            mv "$AG/$f.plist" "$AG/$f.plist.disabled-$ts"
            echo "  parked $f.plist"
        fi
    done
    # let the old postgres release the data dir and ollama release :11434
    /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D /opt/homebrew/var/postgresql@17 stop -m fast 2>/dev/null || true
    for ((i=0; i<45; i++)); do "$PG_ISREADY" -h 127.0.0.1 -p 5435 -q || break; sleep 2; done
    for ((i=0; i<45; i++)); do curl -sf --max-time 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1 || break; sleep 2; done

    echo "== 2) install wrapper + system daemons =="
    sudo install -m 755 "$STAGE/grepai-watch-boot.sh" /usr/local/bin/grepai-watch-boot.sh
    for p in $DAEMONS; do
        sudo install -m 644 -o root -g wheel "$STAGE/$p.plist" "/Library/LaunchDaemons/$p.plist"
        sudo launchctl bootout "system/$p" 2>/dev/null || true
    done

    echo "== 3) bootstrap in dependency order, waiting for readiness =="
    sudo launchctl bootstrap system /Library/LaunchDaemons/dev.local.postgresql-17.plist
    for ((i=0; i<45; i++)); do "$PG_ISREADY" -h 127.0.0.1 -p 5435 -q && break; sleep 2; done
    sudo launchctl bootstrap system /Library/LaunchDaemons/dev.local.ollama.plist
    for ((i=0; i<60; i++)); do curl -sf --max-time 3 http://127.0.0.1:11434/api/tags >/dev/null && break; sleep 2; done
    sudo launchctl bootstrap system /Library/LaunchDaemons/dev.local.grepai-watch-seed.plist

    echo "== 4) verify =="
    sleep 8
    for p in $DAEMONS; do
        echo "--- $p ---"
        sudo launchctl print "system/$p" 2>/dev/null | grep -E "state =|program =" | head -2 || echo "  NOT LOADED"
    done
    echo -n "PG 5435: "; "$PG_ISREADY" -h 127.0.0.1 -p 5435
    echo -n "Ollama 11434: "; curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:11434/api/tags
    echo -n "Hindsight 13581: "; curl -s -o /dev/null -w "%{http_code}\n" --max-time 10 http://127.0.0.1:13581/v1/default/banks
    echo "grepai watcher (system):"; sudo launchctl list | grep dev.local.grepai-watch-seed || true
    echo "DONE. Reboot to confirm boot-start (FileVault passphrase at boot is still required)."
}

do_rollback() {
    echo "== restoring login-only user agents =="
    for p in $DAEMONS; do
        sudo launchctl bootout "system/$p" 2>/dev/null || true
        sudo rm -f "/Library/LaunchDaemons/$p.plist"
    done
    sudo rm -f /usr/local/bin/grepai-watch-boot.sh
    for f in $USER_AGENTS; do
        shopt -s nullglob
        cand=( "$AG/$f.plist.disabled-"* )
        shopt -u nullglob
        if [ "${#cand[@]}" -gt 0 ]; then
            # timestamps are equal width, so the last glob entry is the newest
            mv "${cand[${#cand[@]}-1]}" "$AG/$f.plist"
            echo "  restored $f.plist"
        fi
    done
    /opt/homebrew/bin/brew services start postgresql@17 || true
    /opt/homebrew/bin/brew services start ollama || true
    launchctl bootstrap "gui/$(id -u)" "$AG/com.litellm.grepai-watch-seed.plist" 2>/dev/null \
        || launchctl kickstart -k "gui/$(id -u)/com.litellm.grepai-watch-seed" 2>/dev/null || true
    sleep 6
    echo -n "PG 5435: "; "$PG_ISREADY" -h 127.0.0.1 -p 5435
    echo -n "Ollama 11434: "; curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:11434/api/tags
    echo "grepai watcher (user):"; launchctl list | grep grepai-watch-seed || true
}

case "${1:-install}" in
    install) do_install ;;
    rollback) do_rollback ;;
    *) echo "usage: $0 [install|rollback]" >&2; exit 2 ;;
esac
