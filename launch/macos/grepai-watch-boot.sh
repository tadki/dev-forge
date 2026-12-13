#!/bin/bash
# Wait for Postgres@5435 + Ollama@11434 to be ready, then run grepai watch.
# Installed to /usr/local/bin/grepai-watch-boot.sh; executed by the system LaunchDaemon
# dev.local.grepai-watch-seed at boot (pre-login), as user jerry.
set -u
PG_READY=/opt/homebrew/opt/postgresql@17/bin/pg_isready
for ((i=0; i<120; i++)); do           # up to ~10 min
    pg=0; ol=0
    "$PG_READY" -h 127.0.0.1 -p 5435 -q && pg=1
    curl -sf --max-time 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && ol=1
    [ $pg -eq 1 ] && [ $ol -eq 1 ] && break
    sleep 5
done
exec /opt/homebrew/bin/grepai watch --workspace Seed --project litellm-gateway
