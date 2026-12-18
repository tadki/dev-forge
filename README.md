<div align="center">

# dev-forge

**A self-hosted development toolchain: a JSON-configured hooks engine for Claude Code, scheduled patrol autopilots, and a bootstrap/doctor/rollback installer.**

[![ci](https://github.com/tadki/dev-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/tadki/dev-forge/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT-blue)

</div>

---

## What is this

dev-forge is a standalone repository that hosts development tooling which used to
live inside individual project repositories. It currently provides:

- **Hooks engine** — a single JSON-configured rules engine wired into Claude Code's
  nine hook points. Rules are data (`rules-v2.json` + `rules.d/*.json`), business
  scripts are pluggable, and the engine is fail-open by design: any internal error
  passes the original payload through instead of blocking the host tool.
- **Autopilots** — scheduled patrol scripts (issue hygiene, repo checks, release
  watching) that emit structured JSON for an agent to act on.
- **Installer** — idempotent `bootstrap.sh` to wire the hooks into
  `~/.claude/settings.json`, `doctor.sh` for repeatable health checks, and
  `rollback.sh` to restore the previous registration.
- **Launch sentinels** — systemd/launchd unit templates + env-injected start
  scripts for keeping daemons alive on a workstation (now under
  `assets/services/`).

Design principles:

- **Single source of truth** — register the hook entry by absolute path into this
  checkout; editing a file here takes effect immediately. No deployment copying,
  no symlinks.
- **Decoupled** — no machine- or project-specific paths in code; target
  repositories are provided via environment (`TARGET_REPO_ROOT`). Repo-scoped
  behavior lives in rule `when` conditions, not in the engine.
- **Data-driven** — adding or changing a rule is a JSON edit; adding a hook is
  dropping a script and a rule mount.

## Repository layout

| Directory | Purpose |
|---|---|
| `packages/engine/` | The hooks runtime: `hook-wrapper.sh` → `dispatcher.sh` → `unified/` (engine + rules) → `scripts/` (business hooks + libs) |
| `bootstrap/` | `bootstrap.sh` / `doctor.sh` / `rollback.sh` / `registry-patch.js` + declarative registration manifest |
| `platforms/` | Platform contracts (e.g. `codex/codex.yaml`) |
| `console/` | forge-console: read-only monitoring console (collectors + server + web UI) |
| `bin/` | `forge` — unified asset fetch interface (ref → truth in `assets/` → projection) |
| `docs/` | Hooks implementation guide, usage rules, migration notes; `docs/archive/` for historical snapshots |
| `tests/` | Shell suites + rule validator (hooks engine) |
| `assets/` | Nested checkout of [dev-forge-assets](https://github.com/Popkit-Games/dev-forge-assets) — `adapters/`, `autopilots/`, `services/` (ex-`launch/`), `toolchain/`, `hooks/`, `docs/`, `tests/` live there now (gitignored here, not tracked by this repo) |

## Quick start

```bash
# 1. Clone to a stable location
gh repo clone tadki/dev-forge ~/tools/dev-forge

# 2. One-time install: backs up the current hooks section,
#    renders the 9 hook-point registrations, verifies idempotency
bash bootstrap/bootstrap.sh

# 3. Health check (repeatable)
bash bootstrap/doctor.sh

# 4. Roll back if needed (restores the registration backup)
bash bootstrap/rollback.sh
```

For a workstation setup with systemd, also write the environment file:

```bash
bash bootstrap/bootstrap.sh --write-toolchain-env --target-repo-root /path/to/your/repo
cp assets/services/systemd/toolchain-start-all.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now toolchain-start-all
```

### grepai index watcher (managed)

The grepai watcher keeps the shared `Seed` workspace index fresh. It is split by
machine so a project is never written by two watchers: the Linux workstation
watches its four local projects, the Mac watches only `litellm-gateway`.

```bash
# Linux (105): systemd --user, four local projects
cp assets/services/systemd/grepai-watch-seed.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now grepai-watch-seed
# systemctl --user needs XDG_RUNTIME_DIR (e.g. export XDG_RUNTIME_DIR=/run/user/$(id -u))

# Mac (210): launchd, litellm-gateway only
cp assets/services/launchd/com.litellm.grepai-watch-seed.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.litellm.grepai-watch-seed.plist
```

A *user* LaunchAgent only starts at GUI login, so on a FileVault Mac (no
auto-login) the watcher would not run after a reboot. To start the Mac stack at
boot — before any GUI login — use the system LaunchDaemons in
[`assets/services/macos/`](assets/services/macos/README.md) (PostgreSQL@5435 + Ollama + the grepai
watcher, all running as `jerry`).

Both templates run `grepai watch` in the foreground (supervised by systemd /
launchd), so `grepai watch --status` (which tracks the `--background` daemon)
reports "not running" by design — verify liveness with `systemctl --user
is-active` / `launchctl list`. Neither unit sets a lifetime cap, so the initial
full scan is never killed mid-flight.

### Hybrid retrieval: Dense + BM25 + RRF (CLI + MCP)

grepai's built-in hybrid is ignored under `--workspace` (and its text channel is
only substring matching), so `assets/toolchain/hybrid_search/hybrid_search.py` builds a
local BM25 index over the same `chunks` corpus and fuses it with grepai's dense
results via RRF (k=60). It is an on-demand CLI (no resident service); SQLite FTS5
`trigram` gives Chinese substring matching without a word segmenter.

FTS5 `trigram` cannot index tokens shorter than 3 chars, so 2-char Chinese terms
(e.g. 击杀 / 超时 / 分片 / 判定 / 缓存) are matched by a case-insensitive
`position()` substring fallback over the same `chunks` corpus (no LIKE wildcards, so
a `%`/`_` in a term matches literally) and merged into the BM25 leg before RRF.

All `--project` flags are honored in **both** legs. The dense leg has a 30 s cap by
default (`--dense-timeout` to override); each result carries `dense_timed_out` so a
caller can tell when the dense leg was skipped/timed out.

```bash
python3 assets/toolchain/hybrid_search/hybrid_search.py index     # full build from chunks
python3 assets/toolchain/hybrid_search/hybrid_search.py sync      # incremental reconcile
python3 assets/toolchain/hybrid_search/hybrid_search.py stats     # index vs chunks coverage
python3 assets/toolchain/hybrid_search/hybrid_search.py search "宿主等待上限 击杀" --project godot-qa-toolkit --limit 10
python3 assets/toolchain/hybrid_search/hybrid_search.py search "timeout_pinned" --dense-only   # baseline
```

Requires `psycopg2` (present on 105) or the `psql` binary; the corpus DSN is read
from `~/.grepai/workspace.yaml` unless `--dsn` is passed.

Offline smoke test (no DB/Ollama needed): `python3 assets/toolchain/hybrid_search/smoke_test.py`.

#### MCP tool (agent entry)

`assets/toolchain/hybrid_search/hybrid_mcp.py` is a minimal stdio MCP server exposing a
`hybrid_search` tool (Dense+BM25+RRF; each result carries `dense_rank`, `bm25_rank`,
`rrf_score`, `dense_timed_out`) alongside the existing `grepai_search`. Register it in `~/.claude.json`
`mcpServers` — agent runtimes read that at session start and surface the tool as
`mcp__hybrid__hybrid_search`:

```json
"hybrid": {
  "type": "stdio",
  "command": "python3",
  "args": ["/home/jerry/tools/dev-forge/assets/toolchain/hybrid_search/hybrid_mcp.py"]
}
```

历史 cutover 记录（一次性迁移已完成，**不要在当前安装重复执行**）：[`docs/dev-forge-cutover.md`](docs/dev-forge-cutover.md)。

## How the hooks engine works

```
~/.claude/settings.json   ── 9 hook points (absolute path into this checkout)
        │
        ▼
packages/engine/hook-wrapper.sh       audit log + forward
        ▼
packages/engine/dispatcher.sh         route by alias (unknown alias → pass through)
        ▼
packages/engine/unified/unified-hook.sh
        ▼
packages/engine/unified/engine.js     evaluates rules-v2.json + rules.d/*.json
        │                          mounts scripts/*.sh via run_script
        ▼
hookSpecificOutput (deny / context / modify) → Claude Code
```

- Engine failures are fail-open: original stdin passes through with exit 0, plus
  an audit line in the fire log.
- One-shot suppression state lives in `unified/state/` (gitignored) and is
  scoped per issue/run so multi-agent sessions don't suppress each other.

## Tests

```bash
bash tests/run_all.sh                     # aggregate runner
node --test tests/validator.test.mjs      # rules validator
python3 -m pytest assets/tests/autopilots/ -q    # autopilot suites（真源在 assets）
```

## Contributing

- Work on branches and open PRs against `main` (merge commits only; squash is
  disabled).
- Hooks rules live in two non-overlapping lanes: `rules-v2.json` (engine-level)
  and `rules.d/runscript-mounts.json` (script mounts). See
  [dev-forge-assets/docs/hooks-implementation-guide.md](https://github.com/tadki/dev-forge-assets/blob/main/docs/hooks-implementation-guide.md).
- `assets/adapters/` tools are bound to specific external systems on purpose and
  are exempt from generalization.

## License

MIT
