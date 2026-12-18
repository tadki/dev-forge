<div align="center">

# dev-forge

**A self-hosted development toolchain: a JSON-configured hooks engine for Claude Code, a unified asset fetch CLI, a monitoring console, and an idempotent bootstrap/doctor/rollback installer.**

[![ci](https://github.com/tadki/dev-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/tadki/dev-forge/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-MIT-blue)

</div>

---

dev-forge hosts development tooling for projects that don't want toolchain code
inside their own repositories. The asset **content** (hook rules, autopilots, adapters, service
units) lives in the separate [dev-forge-assets](https://github.com/Popkit-Games/dev-forge-assets)
repository, checked out at `assets/` (gitignored here); this repo owns the
**framework**: engine runtime, fetch CLI, console, installer, tests and CI.

## Why dev-forge

- **Hooks engine.** One JSON-configured rules engine wired into Claude Code's eleven hook
  points (measured 2026-12-18); fail-open by design — any internal error passes the
  original payload through instead of blocking the host tool.
- **`forge` fetch CLI.** One ref-based interface to every asset: resolve, project,
  verify, read/write/run — no consumer ever imports asset internals.
- **forge-console.** Read-only monitoring console: collectors → standard asset model
  (`forge-asset/1`) → token+SSE HTTP API → React UI.
- **Installer.** Idempotent `bootstrap.sh` wires the hooks into `~/.claude/settings.json`;
  `doctor.sh` re-checks; `rollback.sh` restores the previous registration.

## Entrypoints

```text
dev-forge
├─ bootstrap/            # bootstrap.sh / doctor.sh / rollback.sh + registry-patch.js
├─ packages/engine/      # hooks runtime: hook-wrapper.sh → dispatcher.sh → unified/engine.js
├─ bin/forge             # unified asset fetch CLI (registry: forge-registry.json)
├─ console/              # forge-console (collectors + server + web)
├─ platforms/            # platform contract placeholders (e.g. codex)
├─ docs/                 # documentation system (index: docs/README.md)
└─ tests/                # shell suites + validator + python + registry closure guard
```

Design principle in one line: register by absolute path into this checkout (no
deployment copying, no symlinks), keep machine-specific behavior in rule `when`
conditions, and treat rules as data — see
[docs/architecture/overview.md](docs/architecture/overview.md) for the full map.

## Quick start

```bash
# 1. Clone to a stable location
gh repo clone tadki/dev-forge ~/tools/dev-forge

# 2. Check out the asset library (gitignored nested checkout; engine rules live there)
gh repo clone Popkit-Games/dev-forge-assets ~/tools/dev-forge/assets

# 3. One-time install: backs up the current hooks section,
#    renders the hook-point registrations, verifies idempotency
bash bootstrap/bootstrap.sh

# 4. Health check (repeatable) / roll back if needed
bash bootstrap/doctor.sh
bash bootstrap/rollback.sh
```

For a workstation setup with systemd services and the `forge` CLI, see the
runbooks: [docs/runbook/README.md](docs/runbook/README.md).

## Contributing

Work on branches and open PRs against `main` (merge commits only; no force-push,
no self-merge) — full rules in [CLAUDE.md](CLAUDE.md). Hooks rules live in two
non-overlapping lanes (`rules-v2.json` engine-level, `rules.d/runscript-mounts.json`
script mounts); implementation guide:
[dev-forge-assets/docs/hooks-implementation-guide.md](https://github.com/Popkit-Games/dev-forge-assets/blob/main/docs/hooks-implementation-guide.md).

## Documentation

- **[docs/README.md](docs/README.md)** — the documentation index: every doc, its
  category, and the writing specs behind them.
- [docs/architecture/overview.md](docs/architecture/overview.md) — module map,
  dependency red lines, who writes/reads which state.
- [docs/contract.md](docs/contract.md) — machine contracts entry (forge registry
  schema, `bin/forge` command surface, deferred domains).
- [docs/runbook/README.md](docs/runbook/README.md) — task runbooks (console deploy,
  grepai watcher, hybrid retrieval).
- [docs/engineering/README.md](docs/engineering/README.md) — development guides
  (test lanes, run_all conventions, CI).
- [docs/adr/](docs/adr/) — decision records; [docs/doc-maintenance.md](docs/doc-maintenance.md)
  — how to maintain any doc here.

## Development

```bash
bash tests/run_all.sh                                  # aggregate shell suites
node --test tests/validator.test.mjs                   # rules validator
python3 -m pytest tests/ -q                            # python suites
cd console && npx pnpm@9 install && npx pnpm@9 test    # console suites
```

Test lanes, conventions and CI gates: [docs/engineering/README.md](docs/engineering/README.md).

## License

MIT
