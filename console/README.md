# forge-console

dev-forge harness 的只读监控台：采集器（14 个内置）→ 标准资产模型（`forge-asset/1`）→ builtin-http API（token + SSE）→ React Web UI（KOL Neo-Brutalism 设计系统 · 方案 E 紫调夜幕）。

架构现状：[`../docs/architecture/console.md`](../docs/architecture/console.md)；契约：[`../docs/contracts/console.md`](../docs/contracts/console.md)；方案决策：ADR-0003。

## 快速开始

```bash
cd console
npx pnpm@9 install
npx pnpm@9 build            # 三个包 + web
npx pnpm@9 test             # 单元 + API（vitest）
cd e2e && npx playwright install chromium && npx playwright test   # E2E（fixture 确定性数据）
```

本地运行（无 token，绑 127.0.0.1）：

```bash
node packages/server/dist/index.js   # 默认 http://127.0.0.1:7310
```

## 部署（systemd 常驻 + LAN）

```bash
# 一次性：token 写入 env 文件（0600，不进 git）
mkdir -p ~/.config/forge-console
printf 'FORGE_CONSOLE_TOKEN=%s\nFORGE_CONSOLE_PORT=7310\nFORGE_CONSOLE_BIND=0.0.0.0\n' "$(openssl rand -hex 24)" > ~/.config/forge-console/env
chmod 600 ~/.config/forge-console/env

cp deploy/forge-console.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now forge-console
```

LAN 访问（Mac/手机）：Windows 侧 portproxy + 防火墙放行（已配置过的等价命令）：

```
netsh interface portproxy add v4tov4 listenport=7310 listenaddress=0.0.0.0 connectport=7310 connectaddress=127.0.0.1
netsh advfirewall firewall add rule name="forge-console-7310" dir=in action=allow protocol=TCP localport=7310
```

然后从局域网访问 `http://192.168.1.105:7310`，首屏输入 token（存 localStorage）。

> 注意：portproxy/防火墙规则持久于注册表，WSL 重启不影响；但 WSL 服务本身由 systemd user 单元拉起。

## 开发模式（HMR 实时热更，5173）

前端改动即时生效，无需 `pnpm build`（7310 始终展示最近一次构建产物，5173 始终展示当前源码）：

```bash
cp deploy/forge-console-dev.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now forge-console-dev
```

vite dev server 监听 `0.0.0.0:5173`，`/api`、`/healthz` 代理至本机 7310（后端 `forge-console.service` 需在跑，单元已声明 Wants 依赖）。Windows 浏览器直接开 `http://localhost:5173`；Mac/手机 需在 Windows 管理员 PowerShell 加 portproxy（同 7310 套路）：

```
netsh interface portproxy add v4tov4 listenport=5173 listenaddress=0.0.0.0 connectport=5173 connectaddress=<WSL_IP>
netsh advfirewall firewall add rule name="forge-console-dev-5173" dir=in action=allow protocol=TCP localport=5173
```

> 实际部署的 portproxy（2222/8890/7310/5173）都指向 WSL eth0 IP（当前 `172.17.196.205`，`hostname -I` 可查）；WSL 重启后 IP 若变，这些规则需同步更新。

token 按 origin 存 localStorage：`localhost:5173` 与 `192.168.1.105:5173` 各输一次。不用时 `systemctl --user stop forge-console-dev`。

## 结构

| 路径 | 职责 |
|---|---|
| `packages/schema` | forge-asset/1 契约：zod schema + JSON Schema（`asset.schema.json`）+ 类型 |
| `packages/collectors` | 14 个内置采集器 + registry（合并/引用派生/漂移分组/快照）+ effective harness 解析 + 平台适配 |
| `packages/server` | 零框架 HTTP：token 鉴权（除 `/healthz` 与静态资源）、SSE、静态托管、chokidar watch（/mnt 9p 走 polling） |
| `apps/web` | Vite + React UI：11 页，设计 tokens 见 `src/styles/tokens.css` |
| `e2e` | Playwright：fixture 采集器 + 24 条用例（真后端真浏览器） |
| `console.config.yaml` | workspace 注册表（可提交；当前单 workspace `jerry`，kol/godot-mcp/gqt/grepai/dev-forge 均为项目）+ multica/hindsight 配置 |
| `collectors.d/` | 外部采集器投放目录（可执行，stdout 吐契约 JSON；见下） |

## 自建文件注册（registry.d）与通用 metadata

每个扫描记录除基础信封（kind/attach/owner/tags/source 溯源）外，声明还会盖上一套**通用 meta 词汇表**：
`owner` / `category` / `lifecycle(stable|experimental|deprecated)` / `criticality(high|medium|low)` / `runtime(claude-code|multica|both|standalone)` / `docs` / `since` / `notes`。

**声明即归属**（ADR-0011）：`console/registry.d/*.yaml` 里按 `match: {idPrefix|pathPrefix|ids}` 声明我们的文件并写 meta；引擎采集后 overlay 命中 → 盖 `payload.registry = {declared: true, declaredBy}`（声明优先于扫描，扫描器不带归属语义）。声明没命中 → 「未匹配声明」；未命中 = 未声明 = 外部，无中间态。资产页「注册表」标签（`/assets?tab=registry`）的「注册管理」区做覆盖核对，服务页等处在 name 上给已声明文件标 ◆（未声明 ◇）。

```yaml
entries:
  - id: my-domain
    match: { pathPrefix: "/home/jerry/tools/my-thing" }
    meta: { owner: jerry, category: infra, lifecycle: stable, criticality: high, runtime: both }
```

## 服务启停（写操作，仅限自建）

`POST /api/services/actions` `{unit, action: start|stop|restart}` 支持两类资产：

- **systemd**：仅接受已声明（registry.d 盖 declared）且 user 级单元；未声明与 system 级一律 403（system 级需 root）。
- **repo-sync 进程服务**：按 `repo-sync/repos.d/<name>.json` 实值执行。严格 `enabled === false` 时 start/restart 返回 `ok:false`（输出含 `enabled=false`，且不执行任何进程命令），UI 显示中性停用态并隐藏启动/重启；disabled 时仅 API/服务端 stop 可用于清理残留（UI 不提供 start/stop/restart，调用 `POST /api/services/actions`）。注册必须声明非空 `pid_file`，否则所有动作零 exec 拒绝。停止前核对 `/proc/<pid>/cmdline` 的 daemon 与 config；stale pid 按未运行恢复，活 PID 身份不匹配拒杀。

repo-sync 启动不由 `forge-console` 沙箱内的进程直接写宿主。console 自身保持 `ProtectSystem=strict` / `ProtectHome=read-only` / `ReadWritePaths=`，只通过 `systemd-run --user` 创建**自动命名的 transient oneshot launcher**（不显式指定 `--unit`，由 systemd 分配独立且唯一的 transient unit 名称，具体名称格式由 systemd 决定）越过沙箱；launcher 以 `KillMode=process` + `--collect` 运行并退出，真正 daemon 始终由 `nohup python3 … --config …` 启动，stdout/stderr 追加到注册 `log_dir/repo-sync-daemon.log`，pid/state 由 daemon 按注册文件写入。它**不是**按仓命名的 transient daemon unit，也不会被首个 daemon 钉住共享名；pid_file 自锁与 SIGTERM 才是 daemon 生命周期契约。

动作结果以 HTTP 200 + `{ok, output}` 返回；业务拒绝（如停用门、身份不匹配）为 `ok:false`，前端直接展示 output。鉴权、注册表和参数校验错误仍用相应非 2xx。UI 在「服务」页给可控行加 ■停止/▶启动/↻ 按钮（停 forge-console 自身有二次警告）。`FORGE_CONSOLE_DRY_ACTIONS=1` 时只回显命令不执行（E2E 用）。「注册表」页给 kind×自建/外部的统计表与自建资产全量清单，外部服务在服务页标 ◇ EXT。

## 版本树（组合资产）

资产页「版本树」标签（`/assets?tab=versions`）**只列 registry 组合**（`forge-registry.json` entries）——左右布局：左栏按 kind 分组的组合列表，右栏平台指针（truth / projection 指针状态、物化、捕获改动、采纳为真源、删除投影、同步真源）+ 历史树（提交、回拨）+ 成员闭包（各 rev 的 truth 指纹/一致性/共享）+ 漂移左右对照。**文件不建版本树**（文件层漂移在对账区）；非组合 id 的版本树详情 404。

类 2 成员在闭包表带 `md`/`json` 徽标与来源注记（`包装文件 · 正文` / `包装文件 · 内容视图`）；类 3 组合（`hook:*` 或成员含 `hooks-registration.json`）内嵌「生效通道」面板（安装器 verify 记录 `custom:devforge-hook-registration-verify`、`hook-registration-drift` 对账条目、重跑安装器 merge 动作走 confirm 门、落点观测跳文件切片）。每个资产详情底部有「引用」面板（`GET /api/refs`，列出引用该资产的入站引用与 pin/浮动/落后/断链状态）。

## 平台对账（声明 × 实际 + 双向同步）

资产页「注册表」标签（`/assets?tab=registry`）底部的「平台对账」区把 `registry.d` 声明与采集器看到的平台实际状态对账（非组合文件的差异视图 — 组合（资产）的版本差异在「版本树」标签），差异逐条 warning 并可选择方向同步（**写操作逐次确认**）；每条差异可展开看左右对照 diff（库内真源 ↔ 生产实测 / 平台 ↔ 物化 workdir）。

**声明**：`registry.d/*.yaml` entry 增加 `platforms: [claude-code, multica]`（不写 = 不参与归属对账），盖戳到扫描记录 `payload.registry.declaredPlatforms`；记录的 `platforms` 保持采集实际值。

**差异类型**：
- `missing-on-platform`：声明已应用平台 P 但采集未发现 P 上实例（声明未匹配到文件时也触发）。
- `undeclared-platform`：文件实际出现在 P 但声明未包含 P。
- `content-drift`：multica agent instructions ↔ 最新物化 workdir CLAUDE.md 分叉（与平台对账同源）；同 entry 内同名副本 sha 分叉；已声明本地技能 ↔ multica 同名技能（名称归一化配对，如 taskassign ↔ task-assign）内容分叉。
- `uncovered-assets`：有平台归属但未被任何 `platforms` 声明覆盖的自建文件，按 kind×平台分组提示补声明（`custom`/`report` 是采集器派生的观测视图，不参与）。

**动作**（按差异类型给出，方向由用户裁决）：
- 平台 → 本地：`采纳现状`（把实际平台回写进声明）/ `撤销声明`（从声明移除未落地的平台）/ `以 agent instructions 回写 workdir 物化文件`（保留 MULTICA-RUNTIME 前缀）。
- 本地 → 平台：`以物化内容更新 agent instructions`（`multica agent update <platformId> --instructions`）/ 无安全自动路径时仅给出建议命令（如应用到平台、从平台下线）。

**写安全**：
- 客户端只提交 `{key, actionId, confirm:true}`，步骤完全由服务端按当前 state 重算生成——路径、命令、内容均不可由客户端注入；对账项已变化时返回 409 强制刷新。
- 文件写只允许当前采集到的文件路径（白名单），覆盖前自动备份 `*.forge-bak-<ts>`；registry 改写经 YAML Document 保留注释。
- `FORGE_CONSOLE_DRY_ACTIONS=1` 时只回显计划不落盘（E2E 用）；沙箱 `ReadWritePaths` 只放行 registry.d、~/.claude、~/multica_workspaces 与项目根（见 deploy/forge-console.service）。

**API**：`GET /api/reconcile`（报告与每条的 actions/steps 预览）；`POST /api/reconcile/actions` `{key, actionId, confirm:true}` → `{ok, output}`（缺 confirm 400、动作不可执行 400、项已变化 409、执行失败 200 + `ok:false`）。每次 collect 后报告入 `state.reconcile`，warn 诊断（前缀 `[reconcile]`）进 Overview 诊断尾部，`/api/overview` 附 `reconcile` 计数。

## 文件切片（扫描器扫出来的文件并集）

资产页「文件」标签（`/assets?tab=files`）列出所有扫描器扫出来的文件（底层文件层，不是资产）：**按文件坐标去重，一文件一行**（同文件 N 条段级记录折叠为一行，行上显示 kind 构成摘要与扫到它的采集器标签）；可按 已声明 / 未声明 过滤与搜索（文件级 declared = 该路径任一记录 declared；`?q=<路径>` 作为搜索初值，供通道面板等链接直达）。未声明行有「声明」动作（confirm 门）→ `POST /api/declare` 生成 registry.d 条目（path 模式 `match.pathPrefix` 按文件整领），重采后整行翻已声明。`registry:unmatched-*` 合成诊断不是文件，不进文件层（未匹配声明只在注册表切片呈现）。声明（registry.d）只盖在文件上，组合（registry entry）才是资产。

## 平台适配（platforms.d）与平台页

每个平台一份 `console/platforms.d/<id>.yaml`，是该平台对各类资产**读（采集发现）与写（以库为准物化）契约**的唯一声明：`match.pathPrefix` 识别资产归属（first-match-wins，勿用 `/` 这类兜底前缀），`kinds.<kind>.read`（cli 命令 / file 扫描路径 / derived 派生 / none）+ `kinds.<kind>.write`（file-write / command 模板 / none+advice）+ 可选 `scopeField`/`writeByScope`（按 payload 作用域分流写通道，如 `mcp-endpoint` 的 `pool`/`agent-private`/`claude-file`）；顶层 `hooks` 段声明 hooks 适配契约（五槽位 `host`/`events`/`payload`/`installer`/`channel`，或 `unsupported` + 原因），完整性门禁 `hooksCompletenessIssues` 覆盖 `PLATFORM_IDS`。加载时逐文件结构校验（坏文件出 `[platforms]` 诊断并跳过；`DEFAULT_PLATFORMS` 兜底，与 YAML 锁步单测保证一致）。

`mcp-endpoint` 按 `payload.scope` 区分作用域：`pool`（multica 工作区 MCP 池子，`multica workspace mcp list` 仅观测、不声明、不入真源）、`agent-private`（per-agent 私有 endpoint，脱敏读、物化禁自动、平台改动走 adopt 回流）、`claude-file`（`.mcp.json` 脱敏视图）；agent 的池子分配开关在 `payload.mcpAssignments`（`multica agent mcp list`）。`autopilot-registration` 在 multica 的写通道为 `multica autopilot update <id> --description <content>`（正文取 `payload.description`）。

**平台适配器**（`collectors/src/platforms/{adapter,plan,executors}.ts`）：每平台一个 `PlatformAdapter { read, planWrite, planFileWrite }`（`getAdapter(id)`，注册表与 `DEFAULT_PLATFORMS` 锁步）——read 委托对应采集器；write 规划走 `plan.ts`（通道取 YAML 声明，command 模板与 YAML `write.cmd` 锁步）；写执行走共享原语 `executors.ts`（`writeFileWithBackup` / `runCommandWithContent` / `resolveContent` / `rewriteStoreRecord` / `trashStoreRecord`），四处调用方（reconcile-action / asset-content-action / intake-action / migrate apply）共用；安全编排（白名单、dry-run）留在各动作。

资产页「平台」标签（`/assets?tab=platforms`）按平台归集实有资产（按 kind 分类，点行看清单），并展示每 kind 的读写契约；`GET /api/platforms` 返回同一视图（payload 不进 JSON），无声明命中的资产（如 `systemd://`）落「未适配」桶。

**新增平台四步**（如 OpenCode）：① `packages/schema/src/schema.ts` 的 `PLATFORM_IDS` 加 id（registry.d 声明枚举放行）；② 复制一份 `platforms.d/<id>.yaml` 声明 match + 逐 kind read/write + 顶层 `hooks`（五槽位或 `unsupported`+原因），并同步 `platforms.ts` 的 `DEFAULT_PLATFORMS`（锁步单测兜底）；③ 写采集器，发出以 `match.pathPrefix` 开头的 `source.path`；④ 完成——平台页与 `/api/platforms` 自动渲染，对账 adopt/push 自动按声明执行。

## 维护脚本（@forge/migrate）

`console/packages/migrate/package.json` 暴露两个脚本（先构建 `@forge` 包：`cd console && npx pnpm@9 build`；参数与输出契约见 [`../docs/contracts/migrate.md`](../docs/contracts/migrate.md) §4）。在仓库根直接跑其构建产物：

```bash
# 导出已声明的类 2 包装资产（package 脚本名 export-wrapped）：写 assets/{agents,skills,registrations,endpoints}/ 包装文件 + 补 forge-registry.json entry（幂等；--dry-run 零写入）
node console/packages/migrate/dist/wrapped-export-cli.js --store-dir console/state/first-party --assets-root assets --registry forge-registry.json --dry-run

# refs 闭包门禁（package 脚本名 refs-gate）：包装 schema + 内容引用 ⊆ entry.refs + 目标存在/kind 匹配 + 自引用/环
node console/packages/migrate/dist/refs-closure-cli.js --registry forge-registry.json --assets-root assets
```

## 扩展接入（新增一个监控域）

1. **内置**：`packages/collectors/src/collectors/<domain>.ts` 实现 `Collector` 接口，注册进 `builtinCollectors`。
2. **外部脚本**：丢可执行到 `console/collectors.d/`（任意语言），stdout 输出 `forge-asset/1` Collection JSON（契约见 `packages/schema/asset.schema.json`）。
3. **REST 推送**（兜底）：`POST /api/custom/assets`（Bearer token），body 为同一契约。
4. **声明式**：项目根放 `.forge.yaml` 登记额外资产（M2）。

未知 kind 自动落「通用资产」页的 JSON 视图，永不白屏。

## 环境变量（服务）

| 变量 | 默认 | 说明 |
|---|---|---|
| `FORGE_CONSOLE_TOKEN` | （空） | 为空 = 本机模式全放行；生产必设 |
| `FORGE_CONSOLE_PORT` | `7310` | |
| `FORGE_CONSOLE_BIND` | `0.0.0.0` | 本机模式建议 `127.0.0.1` |
| `FORGE_CONSOLE_CONFIG` | `console.config.yaml` | 配置路径 |
| `FORGE_CONSOLE_WATCH` | `on` | `off` 关闭文件监听（测试用） |
| `FORGE_REPO_SYNC_START_TIMEOUT_MS` | `10000` | repo-sync 启动后等待匹配 pid/daemon 的窗口；超时文案由此值推导 |
| `FORGE_REPO_SYNC_STOP_TIMEOUT_MS` | `5000` | restart 等待旧 daemon 退出的窗口；超时则不重新拉起 |
