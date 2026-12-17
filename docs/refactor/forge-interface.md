# forge 统一取用接口（Phase 4 第一批交付，2026-12-17）

## 交付物

| 项 | 位置 | 状态 |
|---|---|---|
| forge CLI | `bin/forge`（symlink 到 `~/.local/bin/forge`） | ✅ resolve/get/sync/run/status/list |
| ref 注册表 | `forge-registry.json`（dev-forge 根） | ✅ 7 条（adapter/autopilot×4/toolchain/script） |
| 投影区 | `~/.local/share/dev-forge/projections/` | ✅ 布局：`<proj_rel>/<peel_rel>`（strip_prefix 维持资产内相对层级） |
| 审计 | `~/.local/share/dev-forge/projections/.audit.jsonl` | ✅ sync/run 落行 |
| 投影区采集器 | `console/packages/collectors/src/scan/sources/devforge-projections.ts` | ✅ 17 资产 in-sync，drift 进 diagnostics |
| autopilot 描述改引用式 | 平台侧 6 条（02ecd802/7f54ea39/5a40f7e4/cc0e3567/a08b4ae1/4669e3e9） | ✅ 已改，02ecd802 触发验证通过（并发现/修复 SEE-1759 truth_root 问题） |

## 使用

```bash
forge list                          # 已注册 ref
forge resolve <ref>                 # ref → 投影路径 + 真源指纹
forge status <ref>                  # drifted?
forge sync <ref>                    # 真源 → 投影区（重物化）
forge get <ref>                     # 内容模式信封
forge run <ref> [-- args...]        # 解析→校验→执行（stale 自动重物化）
```

## 投影区布局约定（事故校准后）

- `proj_rel` 必须是目录；投影内文件路径 = `$PROJ_ROOT/<proj_rel>/<truth_rel 去掉 strip_prefix>`
- 单文件 ref 也要有自己的目录（`adapter/hindsight-mcp-remote/…`）
- 删/重建投影区后必须对所有 ref 重跑 `forge sync`（2026-12-17 hindsight 桥断链教训）
- multica workspace 共享 MCP 库的 hindsight 条目现在指向：
  `~/.local/share/dev-forge/projections/adapter/hindsight-mcp-remote/hindsight-mcp-remote.py`

## 待做（Phase 4 批 2+）

- [ ] `forge set <ref>`：写投影 + 审计（接口读写完整）
- [ ] 版本管理：投影线 git（每条投影一个 git 线，扫描新增版本自动 commit；adopt 时接续/重锚；见 migration.md「版本管理」）
- [ ] HTTP 接口 `/api/assets/:ref` + `/api/assets/:ref/versions`（跨机）
- [ ] 收编流程 UI（scan candidates）
