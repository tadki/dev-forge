# 生产基线快照（Phase 0，2026-12-16T14:08Z）

作为 Phase 0–3 全流程的对照基线。每阶段改完后重抓同口径并对比。

## 控制台 API（`http://127.0.0.1:7310`，Bearer token 来自 `~/.config/forge-console/env`）

| 指标 | 基线值 |
|---|---|
| `/api/overview` total | 266 |
| `/api/overview` firstPartyTotal | 165 |
| `/api/overview` collectors | 13 |
| `/api/overview` diagnostics | 30 |
| `/api/overview` lastCollectedAt | 2026-12-16T14:08:30.571Z |
| `/api/reconcile` summary | `{missing:1, undeclared:0, drift:1, store:46, patch:0, uncovered:5, total:63}` |
| `/api/reconcile` items by type | store-drift 46 · ledger-orphan 10 · uncovered-assets 5 · content-drift 1 · missing-on-platform 1 |

说明：store-drift 46 / ledger-orphan 10 / uncovered-assets 5 / content-drift 1 / missing-on-platform 1 是改造前既有差异，不属本次拆库引入；对比时看是否出现**新增**非预期项。

## 钩子链路

| 指标 | 基线值 |
|---|---|
| `~/.claude/hook-fire.log` 行数 | 41090 |
| 最近事件 | `[2026-12-16T13:37:29Z] event=SessionEnd agent=- rules=29 fired=- action=none` |
| `claude-hooks/unified/state/` 哨兵数 | 7497（`.hook-fired-*`，gitignored） |
| settings 注册 | 11 时点全部指向 `/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh <Event> unified-hook` |

## 服务状态

| 单元 | 级别 | 基线 |
|---|---|---|
| forge-console.service | user | active |
| forge-console-dev.service | user | active |
| grepai-watch-seed.service | user | active |
| multica-telegram-notifier.service | user | active |
| toolchain-start-all.service | system | active（unit 文件在 system 单元列表） |

## multica 平台 autopilot（`multica autopilot list`）

active 7 条：`470ae425` KOL CI 红源处理、`7465916a` 真机 CI 红源处理、`4669e3e9` 仓库结构周检（Refacty，create_issue）、`cc0e3567` 工具链半周检 Agent 评审（Archi，create_issue）、`02ecd802` 工具链日检 Daily Toolchain Check、`a08b4ae1` 架构半周检 Agent 评审（Refacty，create_issue）、`5a40f7e4` 架构日检 Daily Architecture Check、`7f54ea39` Multica Update Watchdog、`5513ff4d` 扫描并补全无 project/label 的 Issue。
paused 2 条：`d655880c` 本地仓库巡检、`87c49136` 每日总结报告。

## 复核命令

```bash
set -a; . ~/.config/forge-console/env; set +a
curl -s -H "Authorization: Bearer $FORGE_CONSOLE_TOKEN" http://127.0.0.1:7310/api/overview | python3 -m json.tool | head -40
curl -s -H "Authorization: Bearer $FORGE_CONSOLE_TOKEN" http://127.0.0.1:7310/api/reconcile | python3 -c "import json,sys; print(json.load(sys.stdin)['summary'])"
wc -l ~/.claude/hook-fire.log; ls -A claude-hooks/unified/state | wc -l
systemctl --user is-active forge-console forge-console-dev grepai-watch-seed multica-telegram-notifier
systemctl is-active toolchain-start-all
multica autopilot list
```
