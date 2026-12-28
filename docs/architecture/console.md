# forge-console（架构现状）

> **源码边界**：`console/`（pnpm monorepo：`packages/{schema,collectors,server,versioning,migrate}`、`apps/web`、`collectors.d/`、`registry.d/`、`platforms.d/`、`state/`）
> **关联契约**：[docs/contracts/console.md](../contracts/console.md)（forge-asset/1、API 面）；[versioning.md](../contracts/versioning.md)、[migrate.md](../contracts/migrate.md)、[forge-cli.md](../contracts/forge-cli.md)
> **关联决策**：[ADR-0001](../adr/0001-forge-console-four-layer-plan.md)
> **核对基准**：2026-12-28，共享分支 `4e871a9`。本文只写此刻为真的结构，方案取舍见关联决策。

## 1. 职责边界

- **负责**：把 harness 体系（agents / 指令 / hooks / skills / 服务 / autopilots / 投影与版本）采集为标准记录模型，提供只读 API 与 Web 监控台，并承载动作面（对账动作、版本树操作、迁移、声明——全部 confirm 门）。
- **不负责**：资产内容真源（在 `assets/` 资产库）；hooks 引擎执行（`packages/engine/`）；multica 平台自身；bootstrap/doctor 注册链（`bootstrap/`）。

## 2. 结构与数据流

```mermaid
flowchart LR
  subgraph collect["采集层"]
    builtin["内置采集器 ×14<br/>packages/collectors"]
    ext["console/collectors.d/*.sh<br/>外部采集器（stdout 契约 JSON）"]
    push["POST /api/custom/assets<br/>REST 兜底"]
  end
  subgraph model["规范层"]
    schema["packages/schema<br/>forge-asset/1（zod + JSON Schema）"]
    overlay["store/overlay（registry.d 盖戳）<br/>store/composition（组合解析）"]
  end
  schema --> server
  subgraph serve["服务层"]
    server["packages/server<br/>builtin-http + SSE + 静态托管（:7310）"]
  end
  subgraph act["动作面（confirm 门）"]
    reconcile["scan/reconcile 对账"]
    versioning["packages/versioning 组合版本树"]
    migrate["packages/migrate 迁移"]
    declare["scan/declare 声明"]
  end
  builtin --> schema
  ext --> schema
  push --> schema
  overlay --> server
  collect --> overlay
  builtin -- "syncTruth / captureFiles（包装资产）" --> versioning
  server --> web["apps/web<br/>React（Vite，无组件库）"]
  act --> server
```

读图：采集层把扫到的文件归一成 `forge-asset/1` 记录；overlay 按 `registry.d/owned.yaml` 盖声明戳、composition 解析组合成员；server 校验/脱敏/漂移分组后经 HTTP + SSE 供 UI 与外部消费；动作面（对账 / 版本树 / 迁移 / 声明）全部经 confirm 门与共享写执行原语落到生产或真源。

- 采集器构成（内置 14 个 + 外部 `collectors.d/`）与单一路径规则见 [module-boundaries.md §1](module-boundaries.md)。
- **包装资产捕获流**：`devforge-projections` 对包装 kind entry 读 `assets/` 包装文件同步 `truth` 分支，按 `wrappedFiles` 经 `captureFiles` 写 `projection/<platform>`；采集资产由引擎经 `ctx.shadowAssets` 注入上一轮 `state.assets`（一轮滞后），截断内容禁 capture。形状与边界见 [contracts/console.md](../contracts/console.md) §8。
- **UI 组件**：版本树详情页成员带 `md`/`json` 徽标与包装文件注记；类 3 通道组合（`hook:*` 或成员含 `hooks-registration.json`）内嵌 `ChannelPanel`（安装器 verify 记录 + `hook-registration-drift` 条目 + 重跑安装器 merge）；资产详情内嵌 `RefsPanel`（`GET /api/refs` 的入站引用）；文件切片支持 `?q=` 初值。
- **资产页**（`/assets?tab=…`）四个切片：版本树（组合资产；registry entry）、平台（按平台）、注册表（归属/注册/已声明清单 + 平台对账区 — 非组合文件差异）、文件（所有扫描器扫出来的文件并集：**按文件坐标去重，一文件一行**（kind 构成摘要 + 采集器标签），已声明/未声明两过滤，未声明行「声明」动作 → `POST /api/declare`）。资产 = 人工注册的组合（registry entry）；文件 = 扫描产物，不是资产。
- 平台契约真源：`console/platforms.d/*.yaml`（claude-code / multica；含顶层 `hooks` 适配契约与 `scopeField`/`writeByScope` 按作用域写通道，见 [contracts/console.md](../contracts/console.md) §10；新平台三件套见 `platforms/codex/README.md`）。

## 3. 关键状态与副作用

| 读写目标 | 操作 | 生命周期与清理 |
|---|---|---|
| `console/registry.snapshot.json` | 采集产物原子写 | 随采集刷新；入库跟踪 |
| `console/state/` | 运行态（first-party store、projection-links） | 随部署；不入 git |
| `~/.config/forge-console/env` | 部署写 `FORGE_CONSOLE_TOKEN` 等（0600，不进 git） | systemd 单元读取 |
| `~/.local/share/dev-forge/versioning/<assetId>.git` | 版本树 bare 仓（机器本地） | 可重建（truth 为 assets 镜像） |
| 资产库 `assets/`（经 adopt） | 唯一真源写通道：精准 add truth_files | 走资产库 PR 规则 |
| 生产落点（经 adapter planWrite + executors） | 备份 `.forge-bak-<ts>` 后写 | 备份保留供 rollback |

## 4. 安全边界

- **鉴权**：`FORGE_CONSOLE_TOKEN`（Bearer）；未配置 token = 本机模式全放行（仅限 127.0.0.1 场景）。绑定由 `FORGE_CONSOLE_BIND` 控制（部署默认 `0.0.0.0`，LAN 访问经 Windows portproxy，见 `console/README.md`）。
- **脱敏**：env/PAT/token 类值在采集层即替换为 `valueRedacted`，UI 拿不到原文。
- **任意读防护**：内容端点只回传已登记 `source.path` 的文件内容，路径不做参数拼接。
- **动作面**：全部写动作过 confirm 门 + 备份 + 审计；dry-run 零副作用。

## 5. 设计系统

KOL 形制移植（Neo-Brutalism × 打字机档案 · 方案 E 紫调夜幕）：色板/字号/间距/阴影全部 tokens 化于 `apps/web/src/styles/tokens.css`（唯一色板源，禁散值 hex）；组件规格与布局气质见 [ADR-0001](../adr/0001-forge-console-four-layer-plan.md)。

## 6. 运行与部署

构建、本地运行、systemd 常驻、LAN portproxy、HMR 开发模式的操作手册见 `console/README.md`（组件运行手册）。CI 的 `console` job（构建 + 单测 + E2E fixtures）见 [engineering/ci.md](../engineering/ci.md)。

## 7. 已知限制

- `.forge.yaml` 声明式接入与 SQLite 资产历史未实施；Windows 侧 harness 只登记不采集（见 [contracts/console.md](../contracts/console.md) §7）。
- 类 2 包装资产捕获消费上一轮采集资产（一轮滞后注入，`ctx.shadowAssets`）；截断采集禁 capture。
