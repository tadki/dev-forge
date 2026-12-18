# Runbooks — index

This directory holds task-oriented operation guides: how to run a task end to end and how to troubleshoot it. Architecture rationale lives in [`docs/architecture/`](../architecture/overview.md); precise flags/fields live in [`docs/contract.md`](../contract.md).

| Booklet | What it covers |
|---|---|
| [`console/README.md`](../../console/README.md) | forge-console operations: build, local run, systemd deploy, LAN access, HMR dev mode (Chinese, component-local) |
| root [`README.md`](../../README.md) | Install & quick start: `bootstrap/bootstrap.sh`, `doctor.sh`, `rollback.sh`, `bin/forge` entry tree |

The grepai index watcher and the hybrid retrieval CLI/MCP are asset-library tooling
(`assets/toolchain/hybrid_search/`, `assets/services/` — dev-forge-assets checkout);
their usage docs belong to the asset repository. This booklet index only points at them.

## Conventions

- Every copy-paste command in these booklets has been actually run; if a command could not be run, the booklet says so ("not run") instead of pretending.
- Service units are supervised (systemd `--user` / launchd): check liveness with `systemctl --user is-active` / `launchctl list`, not with the tool's own `--status` where it tracks a different daemon mode.
- Token/env files (e.g. `~/.config/forge-console/env`) are 0600 and never committed.
