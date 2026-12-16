# 跨机器口子（机器 profile）

> 本次**只留结构位置**，不实现多机器同步或跨机管理；当务之急是把 Claude Code 与 multica 两个平台适配好。

## 原则

1. **资产库是单一真源，机器之间不要求同步**：每台机器各自检出 `dev-forge` 与 `dev-forge-assets`（或共享真源库的另一份载体），框架不假设机器之间有网络同步。
2. **资产 manifest / 平台契约不写本机绝对路径**：使用逻辑引用（`<assetRoot>`、`<devforge>`、`<project:kol>` 等），由机器 profile 解析。
3. **每台机器一套配法**（profile）：本机有哪些检出、启哪些平台适配器/采集器、跑哪些服务，全部在 profile 里声明；同一份资产在不同机器上可以投影不同子集。

## 现有配置分层（Phase 0 起）

- `console/console.config.yaml`（**机器本地配置**）：
  - `home`、`devforge`：本机仓库位置（沿用）。
  - `assetRoot`（新增，可选，默认 `devforge`）：资产库检出位置；Phase 1 起采集器经统一的 `ctx.paths.assetRoot` 取根。
  - `machineProfile`（新增，可选）：将来指向机器 profile 文件（`~/.config/dev-forge/machines/<hostname>.yaml` 或仓内 `machines/`）；当前缺省 = 本机。
  - `hooksEngineDir`（新增，可选）：钩子引擎机制目录（默认 `devforge/claude-hooks`）。
- 未来 profile 文件示意（未实现）：

```yaml
# ~/.config/dev-forge/machines/wsl-105.yaml
machine: wsl-105
roots:
  devforge: /home/jerry/tools/dev-forge
  assetRoot: /home/jerry/tools/dev-forge-assets
  home: /home/jerry
platforms: [claude-code, multica]
collectors: [claude-global, claude-projects, multica, devforge-hooks, ...]
services: [forge-console, toolchain-start-all, grepai-watch-seed]
```

## 资产侧约束

- `manifest.yaml` 的 `scope.machines`（可选）声明资产只在哪些机器投影；不写 = 不限。
- 迁移计划（`packages/migrate`）以「机器 profile × 平台适配器能力」为输入，不读本机硬编码路径。
- 跨机器部署/同步能力（可选方向）：后续可加远程适配器（SSH 之类），但框架核心不依赖机器间实时同步。
