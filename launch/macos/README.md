# Mac boot autostart (system LaunchDaemons)

On the Mac (192.168.1.210) the grepai watcher must keep indexing after a reboot
**without a GUI login**. FileVault blocks auto-login, and `grepai`, Ollama and
PostgreSQL\@17:5435 are all login-only *user* LaunchAgents — so none of them start
before login. These system LaunchDaemons run as `jerry` **at boot, after the
FileVault disk unlock, before any GUI login**:

| File | Role |
|---|---|
| `dev.local.postgresql-17.plist` | PostgreSQL 17 on `:5435` (grepai vector store) |
| `dev.local.ollama.plist` | Ollama on `:11434` (qwen3 embeddings) |
| `dev.local.grepai-watch-seed.plist` | grepai watcher; execs `grepai-watch-boot.sh` |
| `grepai-watch-boot.sh` | waits for PG `:5435` + Ollama `:11434` ready, then `grepai watch` |

The watcher waits for its dependencies so boot ordering never breaks it; `KeepAlive`
+ `ThrottleInterval` self-heal.

## Install (one-time, as `jerry`; has sudo)

```bash
bash launch/macos/install-boot-daemons.sh install
```

It stops and **parks** the login-only user agents (`ollama`, `postgresql@17`, and
the `com.litellm.grepai-watch-seed` agent) so they never race the system daemons —
two grepai writers would corrupt the index — installs the daemons + wrapper, and
bootstraps them in dependency order. The stack restarts once (PG/Ollama/grepai
briefly unavailable).

## Verify

```bash
sudo launchctl print system/dev.local.postgresql-17   | grep -E "state =|program ="
sudo launchctl print system/dev.local.ollama          | grep -E "state =|program ="
sudo launchctl print system/dev.local.grepai-watch-seed | grep -E "state =|program ="
# state = running ; PG :5435 and Ollama :11434 listening
```

Reboot to confirm boot-start — the FileVault disk passphrase at boot is still
required (inherent to FileVault).

## Rollback

```bash
bash launch/macos/install-boot-daemons.sh rollback
```

Removes the system daemons and restores the brew (`ollama`, `postgresql@17`) and
grepai login-only user agents.

> Paths assume the Homebrew Apple-Silicon layout (`/opt/homebrew`) and that
> `~/.grepai/workspace.yaml` uses PostgreSQL `:5435` + Ollama `:11434`.
