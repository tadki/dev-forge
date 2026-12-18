# Toolchain — grepai index watcher & hybrid retrieval

## When to use

Use this booklet when you are setting up or troubleshooting the shared `Seed` grepai index
watcher (systemd on Linux 105, launchd on Mac 210), or when you need hybrid retrieval
(Dense + BM25 + RRF) over the same index via CLI or MCP. For forge-console operations see
[`console/README.md`](../../console/README.md); for install/rollback see the root `README.md`.

## Prerequisites

- The assets checkout (`assets/` nested checkout of dev-forge-assets) is present — the
  `assets/services/` unit templates and `assets/toolchain/hybrid_search/` scripts live there.
- `psycopg2` (present on 105) or the `psql` binary; corpus DSN is read from
  `~/.grepai/workspace.yaml` unless `--dsn` is passed.

## Typical examples

```bash
# Linux (105): systemd --user, four local projects
cp assets/services/systemd/grepai-watch-seed.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now grepai-watch-seed
# systemctl --user needs XDG_RUNTIME_DIR (e.g. export XDG_RUNTIME_DIR=/run/user/$(id -u))

# Mac (210): launchd, litellm-gateway only
cp assets/services/launchd/com.litellm.grepai-watch-seed.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.litellm.grepai-watch-seed.plist
```

### grepai index watcher (managed)

The grepai watcher keeps the shared `Seed` workspace index fresh. It is split by
machine so a project is never written by two watchers: the Linux workstation
watches its four local projects, the Mac watches only `litellm-gateway`.

A *user* LaunchAgent only starts at GUI login, so on a FileVault Mac (no
auto-login) the watcher would not run after a reboot. To start the Mac stack at
boot — before any GUI login — use the system LaunchDaemons in
[`assets/services/macos/`](../../assets/services/macos/README.md) (PostgreSQL@5435 + Ollama + the grepai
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

## Output & exit codes

- `hybrid_search.py` subcommands print a summary to stdout; `stats` compares the local
  index against `chunks` coverage; each search hit carries `dense_rank`, `bm25_rank`,
  `rrf_score`, `dense_timed_out`.
- Service templates exit through systemd/launchd; liveness is read from
  `systemctl --user is-active` / `launchctl list`, not from `grepai watch --status`.

## Failure semantics

| Symptom | Cause | What to do |
|---|---|---|
| `grepai watch --status` says "not running" while the service is up | `--status` tracks the `--background` daemon; units run `grepai watch` in the foreground on purpose | check `systemctl --user is-active grepai-watch-seed` / `launchctl list` |
| 2-char Chinese query misses | FTS5 `trigram` cannot index tokens < 3 chars | matched by `position()` fallback in the BM25 leg; verify with `stats` |
| Dense leg slow / skipped | 30 s default cap (`--dense-timeout` to override) | inspect `dense_timed_out` on each result |
| `systemctl --user` fails | `XDG_RUNTIME_DIR` unset | `export XDG_RUNTIME_DIR=/run/user/$(id -u)` |

## Boundaries

- One watcher per project: never run two machines' watchers over the same project.
- `assets/` is a gitignored nested checkout; edits to the scripts/templates belong to the
  dev-forge-assets repository, not this one.

## Command reference

Reference for `assets/toolchain/hybrid_search/hybrid_search.py` (aligned 2026-12-18):

| Subcommand | Flags | Purpose |
|---|---|---|
| `index` | — | full build from chunks |
| `sync` | — | incremental reconcile |
| `stats` | — | index vs chunks coverage |
| `search <query>` | `--project <name>`, `--limit <n>`, `--dense-only`, `--dense-timeout <sec>` | hybrid search (both legs honor `--project`) |
| `smoke_test.py` | — | offline smoke test (no DB/Ollama) |
