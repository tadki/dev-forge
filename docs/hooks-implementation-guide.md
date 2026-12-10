# CC Hooks 团队实现方案

> 本文档说明 KingOfLikes 团队 Claude Code (CC) hooks 的**落地架构**和**官方 settings 配置格式**。
> 官方 hooks 事件/字段/返回值等通用用法见 `hooks-usage-rules.md`。
>
> **v2 单轨架构（SEE-1330，2026-09-20 终态）**：原「wrapper → dispatcher 按别名路由 → 业务脚本」的散装 v1 体系已收敛为**统一引擎（unified-hook）单轨**——settings 全时点仅注册 unified-hook，全部触发条件/拦截语义由配置驱动（`unified/rules-v2.json` + `unified/rules.d/*.json`），复合逻辑钩子以 `run_script` 挂载复用原脚本。迁移前后行为对照与全过程记录见 `hooks-v2-migration-map.md`。本文档已按 v2 终态重写；v1 三层调用链描述仅作历史参考保留在迁移对照清单中。

---

## 1. 架构概览

### 1.1 调用链路（v2 单轨）

```
CC hook 事件（11 时点 × matcher *）
  ↓
settings.json（全局 ~）：11 时点统一注册，绝对路径直指本仓检出
  "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh <HookType> unified-hook"
~/tools/dev-forge/claude-hooks/hook-wrapper.sh（记录日志 + exec dispatcher.sh unified-hook）
  ↓
~/tools/dev-forge/claude-hooks/dispatcher.sh（P4 收敛后仅剩 unified-hook case，脚本自定位）
  ↓
~/tools/dev-forge/claude-hooks/unified/unified-hook.sh（fail-open 入口：stdin 缓冲 + HOOK_SCOPE_ID 映射）
  ↓
unified/engine.js（配置驱动求值：on → agents → when → action）
  ├─ action: deny / context / modify  → 引擎直接产出 hookSpecificOutput JSON
  └─ action: run_script               → 挂载执行业务脚本（全 env 透传，stdout 协议直通）
                                         如 push-guard.sh / mention-check.sh / gdformat-gdlint.sh
                                         / atlas-taskflow-* / auto-pr-on-stop.sh / repo-checkout.sh
                                         / plan-mode-allow.sh（PermissionRequest 时点）
```

三层职责分离：

| 层级 | 文件 | 职责 |
|------|------|------|
| **入口** | `~/.claude/settings.json` → `claude-hooks/hook-wrapper.sh` | CC 触发 hook → 记录日志 → 委托 dispatcher |
| **路由** | `claude-hooks/dispatcher.sh` | 仅识别 `unified-hook` 一个 alias（脚本自定位）；未知 alias 静默透传（fail-open） |
| **求值** | `claude-hooks/unified/engine.js` | 读取规则配置（rules-v2.json + rules.d/*.json），按 `on`/`agents`/`when`/`one_shot` 求值，执行 `deny`/`context`/`modify`/`run_script`/`pending_set`/`pending_context` 动作 |
| **配置真源** | `claude-hooks/unified/rules-v2.json` + `rules.d/` + `bootstrap/hooks-registration.json` | 规则与注册清单的声明式真源，由 `bootstrap/bootstrap.sh` + `bootstrap/registry-patch.js` 渲染进全局 settings（运行期零部署拷贝） |
| **业务** | `claude-hooks/scripts/*.sh`（经 run_script 挂载） | 复合逻辑：push guard / mention 检查 / 格式化 / taskflow 记账 / auto-pr / repo-checkout |

### 1.2 为什么仍需要 dispatcher

CC 的 settings 加载规则：**只**从用户全局 `~/.claude/settings.json` 读取 hooks 配置（项目级 `.claude/settings.json` 不承载 hooks）。dispatcher 保留两层价值：

1. **引号隔离**：settings command 只含简单脚本路径 + 参数（见 §2.2 设计决策），引号问题由 wrapper 吸收。
2. **单一真源路由**：settings 注册行绝对路径直指 `~/tools/dev-forge/claude-hooks/` 检出，dispatcher 再按自身定位进入同仓 `unified/`，避免各在跑会话按异构配置求值（SEE-1330 事故 4 教训：v2 配置必须单一真源）。

dispatcher 找不到运行物时静默透传 stdin + `exit 0`（零影响，fail-open）。

### 1.3 场景覆盖

| 场景 | 配置来源 | 触发路径 |
|------|---------|---------|
| 用户本地打开 KOL 项目 | 全局 `~/.claude/settings.json` | hook-wrapper.sh → dispatcher.sh（unified-hook）→ dev-forge 检出内 `claude-hooks/unified/` 引擎 |
| Multica Agent 在 workdir 运行 | 全局 `~/.claude/settings.json` | 同上（注册链始终指向 dev-forge 检出） |
| 其他项目 / workdir 无代码 | 全局 `~/.claude/settings.json` | dispatcher 静默跳过（透传） |

> **注意**：项目级 `.claude/settings.json` 不定义 hooks；settings 注册唯一真源为仓库 `bootstrap/hooks-registration.json`（声明式清单），由安装器渲染到全局 `~/.claude/settings.json`。11 时点 = PreToolUse / PostToolUse / SessionStart / SessionEnd / Stop / SubagentStop / UserPromptSubmit / Notification / PreCompact / PostCompact / PermissionRequest，matcher 全 `*`，触发面收敛在引擎内 when 树。

---

## 2. 全局 settings.json hooks 配置

### 2.1 当前配置（v2 终态）

路径：`~/.claude/settings.json`（仅展示 hooks 部分）

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh PreToolUse unified-hook" } ] }
    ],
    "PostToolUse": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh PostToolUse unified-hook" } ] }
    ],
    "SessionStart": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh SessionStart unified-hook" } ] }
    ],
    "SessionEnd": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh SessionEnd unified-hook" } ] }
    ],
    "Stop": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh Stop unified-hook" } ] }
    ],
    "SubagentStop": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh SubagentStop unified-hook" } ] }
    ],
    "UserPromptSubmit": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh UserPromptSubmit unified-hook" } ] }
    ],
    "Notification": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh Notification unified-hook" } ] }
    ],
    "PreCompact": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh PreCompact unified-hook" } ] }
    ],
    "PostCompact": [
      { "matcher": "*", "hooks": [ { "type": "command", "command": "/home/jerry/tools/dev-forge/claude-hooks/hook-wrapper.sh PostCompact unified-hook" } ] }
    ]
  }
}
```

> **v2 终态形态**：11 时点 × matcher 全 `*`，全部指向同一 `unified-hook` alias；v1 散装注册（skill-check / mention-check / push-guard 等 11 项 wrapper 行）已全部移除。settings 注册无仓库主副本——声明式真源为 `bootstrap/hooks-registration.json`，由 `bootstrap/bootstrap.sh` 调 `registry-patch.js` 渲染（备份 + 幂等校验；回滚走 `bootstrap/rollback.sh`）。PermissionRequest 时点于 2026-11-03 增补（plan-mode 自动放行迁移，见 §5.1）；PostCompact 时点于 2026-11-22 增补（SEE-1621，压缩完成后触发，matcher `manual` / `auto`，载荷含 `trigger` / `compact_summary`，无决策控制位）。
>
> **路径说明**：生产环境使用上述 dev-forge 检出的绝对路径，避免 WSL 中 `~` 展开不一致；注册链不经过 `~/.claude/hooks/` 部署位。

### 2.2 关键设计决策

1. **command 格式：纯脚本路径**
   ```
   正确: ~/tools/dev-forge/claude-hooks/hook-wrapper.sh PreToolUse unified-hook
   ```
   command 只写脚本路径 + 参数，不要添加 bash 前缀或引号嵌套。

2. **每个 command 携带两个参数：HookType + Alias**
   - `HookType`（$1）：CC 官方事件名（11 时点）
   - `Alias`（$2）：v2 终态恒为 `unified-hook`（dispatcher 仅路由该 alias）

3. **matcher 全 `*`（v2 语义反转）**
   - v1 按 hook 拆多个注册项并在 matcher 层按工具过滤；v2 全时点统一 `*`，触发窗口收敛到引擎内 `when` 树（tool op / file op / command op / payload op / branch op 等组合）——单一注册 + 配置驱动，规则增删零 settings 变更

4. **注册真源为声明式清单**
   - `bootstrap/hooks-registration.json`：11 时点列表 + runtime_artifacts 部署清单 + per-phase 启用/禁用语义（P0–P3 历史 cutover 留档）
   - 任何 hooks 变更先改清单，再由安装器落地；禁止手工直改 settings

### 2.3 规则配置真源（v2 新增）

| 文件 | 内容 | 维护约束 |
|---|---|---|
| `claude-hooks/unified/rules-v2.json` | 15 条配置化规则（skill-check 12 条 v1 等价翻译 + tscn-tres-guard + atlas-postcompact-arm/deliver（SEE-1621 R2 补投）；doc-reminder 死规则已删，SEE-1388 SPEC-004）：`on`/`agents`/`owner`/`blocking`/`when`/`one_shot`/`action[deny\|context\|modify\|run_script\|pending_set\|pending_context]`；owner/blocking 为全规则强制字段，validate-rules.js 强制校验（见 §5.1） | 逐规则等价对照见迁移清单 §6.1；改动须过 validate-rules.js 状态机 |
| `claude-hooks/unified/rules.d/runscript-mounts.json` | 8 条 run_script 挂载规则（push-guard / mention-check / gdformat-gdlint / taskflow×3 / auto-pr / repo-checkout）：`deny_exit_codes` / `on_fail` / `timeout_ms` | 挂载 lane 与 rules-v2 规则段互不交叉编辑 |
| `claude-hooks/unified/rules.d/plan-mode-auto-allow.json` | 1 条 PermissionRequest 挂载规则（plan 模式自动放行，2026-11-03 自 Mac 全局 settings jq 一行式迁入）：payload op 字符串等值 + run_script 协议直通 | 同上；引擎侧依赖 validate-rules.js HOOK_POINTS 第 11 时点 + when-ops.js payload 字符串等值 |
| `claude-hooks/unified/rules.d/push-guard-gates.json` | 2 条声明式 deny 规则（push-guard-master-gate / push-guard-force-push-gate，SEE-1430b；owner/blocking 由 SEE-1516 §SPEC-018 补登）：`push_refspec` 结构化 op × `repo` op（repos.json 注册表判定 kol/gqt；devforge 仅本地 gates 豁免，远端 main 仍须经 PR（SEE-1527 / SEE-1650）；排除 `--delete`） | 配置化 deny（文案内置，无脚本挂载）；改动须过 validate-rules.js 状态机 |
| `claude-hooks/unified/rules.d/taskstop-sidecar-sync.json` | 1 条 PostToolUse 时点挂载规则（taskstop-sidecar-finished-sync，SEE-1624 §SPEC-018）：tool=TaskStop 后仅接受明确成功且响应与请求 id 一致的停止事件；失败、not found、非法或穿越 id 均不写 | 同上；脚本 `taskstop-sidecar-sync.sh` 仅将既有 `<session>/subagents/agent-<key>.meta.json` 的 `finished` 原子置为 `true`（保留其余字段、幂等），全程 fail-open（异常 exit 0）；`stop-guard-subagents.sh` 语义不变，live 且缺 `finished` 的 agent 仍 exit 2 |
| `claude-hooks/unified/rules.d/stop-guard-subagents.json` | 1 条 Stop 时点挂载规则（stop-guard-live-subagents，SEE-1559 §SPEC-005）：判定/防环在脚本内自检，`run_script` `deny_exit_codes:[2]` → 引擎 exit2 通道直通（非 PreToolUse 保真为 exit 2 + stderr 阻止 Stop） | 同上；脚本 `stop-guard-subagents.sh` 扫描 session `subagents/*.meta.json`，载荷/目录缺失 fail-open |
| `claude-hooks/unified/rules.d/stop-guard-background-tasks.json` | 1 条 Stop 时点挂载规则（stop-guard-background-tasks，SEE-1636）：托管运行（`MULTICA_TASK_ID` 非空）结束回合时 Stop 载荷仍有未结束非 agent 后台任务即 exit 2；判定/门控/防环在脚本内自检，`run_script` `deny_exit_codes:[2]` → 引擎 exit2 通道直通 | 同上；脚本 `stop-guard-background-tasks.sh` 按 status 终态词表判定（缺失/未知按活任务计）、与 `stop-guard-subagents.sh` 并存时由脚本代送其指引（引擎 exitChannel 首条胜出），载荷级 fail-open |
| `bootstrap/hooks-registration.json` | settings 注册声明式真源 + runtime_artifacts 部署清单 | 见 §2.1 |

---

## 3. hook-wrapper.sh 入口层

### 3.1 代码

路径：`~/tools/dev-forge/claude-hooks/hook-wrapper.sh`

```bash
#!/bin/bash
# hook-wrapper.sh - entry point for CC hooks
# Called by CC with hook type as $1 and alias as $2
# Logs to hook-fire.log then delegates to dispatcher.sh

HOOK_TYPE="${1:-unknown}"
ALIAS="${2:-unknown}"
TIMESTAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date +%Y-%m-%dT%H:%M:%S)"

# Dynamic firelog path: repo-level .claude/ when available, global fallback
LOG_FILE="$HOME/.claude/hook-fire.log"
for _dir in "$CLAUDE_PROJECT_DIR" "$PWD"; do
  [ -n "$_dir" ] && [ -d "$_dir/.claude" ] && { LOG_FILE="$_dir/.claude/hook-fire.log"; break; }
done
# Multica workdir pattern: repo checked out inside workdir
if [ "$LOG_FILE" = "$HOME/.claude/hook-fire.log" ]; then
  for _subdir in "$PWD"/*/; do
    [ -d "$_subdir.claude" ] && { LOG_FILE="${_subdir}.claude/hook-fire.log"; break; }
  done
fi

echo "[$TIMESTAMP] [$HOOK_TYPE] alias=$ALIAS" >> "$LOG_FILE" 2>/dev/null || true

exec "$(cd "$(dirname "$0")" && pwd)/dispatcher.sh" "$ALIAS"
```

### 3.2 为什么需要 wrapper

直接在 settings.json 中调用 `dispatcher.sh` 会有引号问题：

```json
"command": "~/tools/dev-forge/claude-hooks/dispatcher.sh \"$OLD_GLOBAL_POS/dispatcher.sh\" PreToolUse"  # v1 时代引号问题示例（历史，OLD_GLOBAL_POS = 旧全局部署位）
```

引入 wrapper 后，command 只包含简单路径 + 参数，不含任何引号。

Wrapper 的职责：
1. 接收 CC 传入的参数，记录日志到 firelog（仓库级 `.claude/hook-fire.log` 或全局回退）
2. 用 `exec` 委托给 `dispatcher.sh`（不驻留额外进程）

firelog 轮转（SEE-1440 §SPEC-025）：三入口写入前经 `maybe_rotate_hook_fire_log`（`scripts/lib/hook-fire-path.lib.sh`）做尺寸上限轮转——超限（缺省 10MiB，`HOOK_FIRE_LOG_MAX_BYTES` 可调）旧档整档转存 `hook-fire.log.1`（单备份，占用有界 2×上限）后新档续写，fail-open 不阻断 hook 链。

---

## 4. dispatcher.sh 路由层

### 4.1 代码

路径：`~/tools/dev-forge/claude-hooks/dispatcher.sh`（settings 注册直指该文件，运行期零部署拷贝）

```bash
#!/bin/bash
# CC Hooks Dispatcher - finds and runs project-level hooks
# Called with alias as argument (e.g. push-guard, auto-pr, repo-checkout)
# Maps alias directly to the final business script

ALIAS="${1:-unknown}"

# Buffer stdin with timeout (WSL fix: interactive bash doesn't propagate EOF properly)
INPUT=""
while IFS= read -r -t 3 line; do
    INPUT="${INPUT}${line}"$'\n'
done
INPUT="${INPUT%$'\n'}"

# WSL-aware project directory detection（与旧版一致，略）

# Find project root containing .claude/hooks/（与旧版一致，略）

# No hooks -> pass stdin through unchanged
if [ -z "$PROJECT_ROOT" ]; then
  printf '%s' "$INPUT"
  exit 0
fi

# Dynamic firelog path: repo-level when available, global fallback
LOG_FILE="$HOME/.claude/hook-fire.log"
[ -n "$PROJECT_ROOT" ] && LOG_FILE="$PROJECT_ROOT/.claude/hook-fire.log"
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [dispatcher.sh] alias=$ALIAS ..." >> "$LOG_FILE" 2>/dev/null || true

# Map alias to final business script.
# SEE-1330 P4 收敛终态：alias 路由仅剩 unified-hook（全局部署位优先，
# 事故 4 修正：v2 配置必须单一真源，checkout 内仅兜底）。
# v1 业务脚本由挂载层 run_script 调用，不经 dispatcher 路由；
# 未知 alias 静默透传（fail-open）。
case "$ALIAS" in
  unified-hook)
    # SEE-1429 最终态：脚本自身相对定位（注册链直指 dev-forge 检出，无兜底分支）。
    SCRIPT="$(cd "$(dirname "$0")" && pwd)/unified/unified-hook.sh"
    ;;
  *)
    SCRIPT=""
    ;;
esac

# Script missing -> pass stdin through unchanged
if [ ! -f "$SCRIPT" ]; then
  printf '%s' "$INPUT"
  exit 0
fi

# Run the project-level hook, piping buffered stdin to it
HOOK_OUTPUT=$(printf '%s' "$INPUT" | PROJECT_ROOT="$PROJECT_ROOT" "$SCRIPT")
EXIT_CODE=$?
# SEE-1185 F5: record the hook result so the daily check can distinguish
# "no failures" from "failures invisible" (firelog previously had no outcome field)
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] [result] alias=$ALIAS exit=$EXIT_CODE script=$(basename "$SCRIPT")" >> "$LOG_FILE" 2>/dev/null || true
if [ "$EXIT_CODE" -ne 0 ]; then
  printf '%s' "$INPUT"
  exit "$EXIT_CODE"
fi
# On exit 0: if hook produced hookSpecificOutput JSON, pass it through;
# otherwise pass the original stdin (passthrough)
if echo "$HOOK_OUTPUT" | grep -q '"hookSpecificOutput"'; then
  printf '%s' "$HOOK_OUTPUT"
else
  printf '%s' "$INPUT"
fi
exit 0
```

### 4.2 项目目录搜索策略

dispatcher.sh 按以下顺序搜索包含 `.claude/hooks/` 的项目根目录：

| 优先级 | 搜索路径 | 说明 |
|--------|---------|------|
| 1 | `$CLAUDE_PROJECT_DIR` | CC 自动注入的项目目录 |
| 2 | `$PWD` | 当前工作目录 |
| 3 | `$PWD/*/`（一级子目录） | 覆盖 Multica workdir 模式（repo checkout 在子目录中） |
| 4 | `TARGET_REPO_ROOT` 环境变量 | 显式注入的目标仓库根（toolchain.env / systemd EnvironmentFile）。SEE-1429 最终态：**WSL 挂载点硬编码候选已退役**（零检出路径耦合，修订 B）——此前版本曾内置 D/C 盘 GodotProjects 主仓库候选 |

**TARGET_REPO_ROOT 的关键作用**：本地会话 `$PWD` 不在项目目录内时，环境注入的目标仓库根确保 dispatcher 仍能定位宿主仓库 hooks 语义。dev-forge 仓内不含任何检出路径字面量——路径字面量只经 bootstrap 写入的 `~/.config/dev-forge/toolchain.env` 流入运行时。

### 4.3 stdin 读取的 WSL 兼容处理

WSL 环境下，CC 启动 bash 时可能附带 `--login -i`（交互式 shell），导致管道 EOF 无法正确传递到 `cat`。dispatcher 改用 `read -r -t 3` 循环读取 stdin，超时 3 秒后自动结束，避免阻塞。

```bash
# WSL-safe stdin buffering
INPUT=""
while IFS= read -r -t 3 line; do
    INPUT="${INPUT}${line}"$'\n'
done
INPUT="${INPUT%$'\n'}"
```

### 4.4 维护检查

- **单一真源**：settings 注册行绝对路径直指 `claude-hooks/` 检出；本仓文件即生效文件，无全局副本同步要求。
- **结果日志**（SEE-1185 F5）：dispatcher 每次执行业务脚本后向 firelog 追加 `[result] alias=<alias> exit=<code> script=<name>` 行，使「没有失败」与「看不到失败」可区分；日检错误率统计应以该 result 行为准。

### 4.5 关键约束

- 用 `"$SCRIPT"` 直接执行（依赖 shebang `#!/bin/bash`），**不要**用 `bash "$SCRIPT"` 包一层
- 每一步失败都必须 fallback 透传 stdin + `exit 0`，**永不阻塞 CC**

---

## 5. Hook 脚本清单（v2 终态）

v2 单轨下「注册项」与「脚本」解耦：settings 共 11 条 unified-hook 注册（每时点一条）；业务脚本经 run_script 挂载规则触发（规则定义在 `unified/rules.d/runscript-mounts.json`），配置化规则在 `unified/rules-v2.json`。

> **维护条款：本表与 `unified/rules-v2.json` + `unified/rules.d/` + `hooks-registration.json` 同步更新。** 任何规则增删、挂载或通道调整，都必须同时更新规则配置与本表，二者不一致视为文档缺陷。拦截型（阻断）hook 必须在表中登记 owner，无 owner 的拦截不允许存在。

### 5.1 现役钩子清单（v2）

| 规则 / 挂载名 | 时点 | 触发（when） | 脚本/载体 | 是否阻断 | Owner |
|-------|------|---------|------|----------|-------|
| `push-guard-mount` | PreToolUse | tool Bash（push 深语义在脚本内；master/force 双段已退役，Check 3 祖先门已随 SEE-1725 删除，Check 4-8：NO_REFSPEC/master 直推/shared-branch/draft/sidecar/gitlink） | `push-guard.sh` | **是**（deny_exit_codes[2] → 引擎转 deny JSON；v1 为 exit 2+stderr，语义等价迁移） | Atlas（工作流规范，SEE-1035 系） |
| `push-guard-master-gate`（rules.d/push-guard-gates.json，SEE-1516 §SPEC-018 补登） | PreToolUse | tool Bash × git push（`push_refspec` 结构化 op，remote 侧整词 master/main）× repo kol/gqt（排除 `--delete`；belt 豁免 = push 目标仓 URL ∈ devforge 注册项（SEE-1527）；仅本地 gates 放行，远端 main 仍须经 PR） | 配置化（deny 文案内置，非 checkout→PR 流程即拦） | **是**（permissionDecision=deny） | Atlas（声明式 push-guard，SEE-1430b；E1 单轨唯一防线） |
| `push-guard-force-push-gate`（rules.d/push-guard-gates.json，SEE-1516 §SPEC-018 补登） | PreToolUse | tool Bash × git push（`push_refspec` 结构化 op，force 判定含短簇全簇/加号 refspec/`--no-force` 豁免）× repo kol/gqt（排除 `--delete`；belt 豁免 = push 目标仓 URL ∈ devforge 注册项（SEE-1527）；仅本地 gates 放行，远端 main 仍须经 PR） | 配置化（deny 文案内置） | **是**（permissionDecision=deny） | Atlas（声明式 push-guard，SEE-1430b；E1 单轨唯一防线） |
| `tscn-tres-guard`（rules-v2） | PreToolUse | tool Write\|Edit × file *.tscn/*.tres | 配置化（context 文案内置） | 否（additionalContext 提醒） | Bachi（场景文件安全） |
| `mention-check-mount` | PreToolUse | tool Bash + command `multica issue comment add`；agents except [Chekky] | `mention-check.sh` | **是**（permissionDecision=deny） | Atlas（评论 mention 规范，SEE-1053 系） |
| skill-check block 规则 ×4（rules-v2）＝ `atlas-workflow-skill-check` / `revy-testing-skill-check` / `archi-doc-edit-skill-check` / `bachi-coding-skill-check` | PreToolUse | agents include × not used_skill；one_shot{scope:run} | 配置化（deny 文案内置） | **是**（规则命中时 permissionDecision=deny） | Atlas（规则引擎，逐规则 owner 同规则 agents 维度） |
| skill-check remind 规则 ×5（rules-v2）＝ `atlas-bash-skill-reminder` / `archi-doc-edit-reminder` / `revy-testing-reminder` / `bachi-coding-reminder` / `recall-reminder` | PreToolUse | agents include / 无 agents（全匹配）；one_shot{scope:run} | 配置化（context 文案内置） | 否（additionalContext） | Atlas（规则引擎） |
| `hindsight-reminder`（rules-v2，SEE-1646 自 recall-reminder 拆分） | PreToolUse | 无 agents（全匹配）、无 when；one_shot{ids:[MULTICA_AGENT_NAME, HOOK_ISSUE_ID]}（agent × issue 窗口，与 recall-reminder 的 agent × run 窗口独立去重）；除名称、文案、窗口外与 recall-reminder 配置一致 | 配置化（context 文案内置：hindsight 召回 owner-order 提醒） | 否（additionalContext） | Atlas（规则引擎） |
| `mention-confirm-check`（rules-v2） | PreToolUse | command `multica issue comment add` × content 提及正则；one_shot{scope:run} | 配置化（deny 文案内置） | **是**（permissionDecision=deny，SEE-1388 SPEC-005 修正：此前误登为提醒） | Atlas（评论 mention 自查规则，SEE-1151 系） |
| `child-issue-guard`（rules-v2，SEE-1388 SPEC-005 补登） | PreToolUse | command `multica issue (create\|update)` × has_flag --parent | 配置化（deny 文案内置） | **是**（permissionDecision=deny） | Atlas（单 issue 任务纪律，SEE-747 系） |
| `grepai-search-reminder`（rules-v2，SEE-1388 SPEC-005 补登） | PostToolUse | command grep/rg/ag/ack 或 tool Grep | 配置化（context 文案内置） | 否（additionalContext） | Atlas（grepai 语义检索引导，SEE-1238 系） |
| `atlas-postcompact-arm`（rules-v2，SEE-1621 R2/R3） | PostCompact | agents include [Atlas]；无 when/repo 过滤（任意仓库/工作目录生效）；**不配置 one_shot（R3：Owner 方案一——每次 compact 均重臂）**，覆盖式写同一 key+session 标记（两次 compact 间无工具调用时单标记）；无 session 拒写（fail-open 审计） | 配置化（`pending_set`：按 CC session 写待提醒标记 `<state>/pending-<key>-<session>`；无输出、非阻断） | 否（非阻断，exit 0） | Atlas（压缩后记账，不直接注入） |
| `atlas-postcompact-deliver`（rules-v2，SEE-1621 R2） | PreToolUse | agents include [Atlas]；任意工具；无 when/repo 过滤；**无 one_shot**（引擎在规则命中时即写 one_shot 哨兵、先于 pending 判定——deliver 若携带哨兵会被压缩前的任意 PreToolUse 永久禁用；补投窗口 = pending 存在性本身）；无 session 拒消费（fail-open 审计） | 配置化（`pending_context`：命中待提醒标记时以 additionalContext 注入完整提醒并清除标记；无标记则静默） | 否（additionalContext，非阻断） | Atlas（压缩后首次工具调用前补投恢复提醒） |
| `atlas-taskflow-mark-a-mount` | PostToolUse | tool Skill（脚本内 taskflow 判定） | `atlas-taskflow-mark-a.sh` | 否（写 /taskflow 状态标记） | Atlas |
| `atlas-taskflow-mark-b-mount` | PostToolUse | tool Bash（脚本内 issue create 判定） | `atlas-taskflow-mark-b.sh` | 否（写状态标记） | Atlas |
| `atlas-taskflow-exit-reminder-mount` | PreToolUse | tool Bash（脚本内 comment add 判定；仅 Atlas 生效） | `atlas-taskflow-exit-reminder.sh` | 条件阻断（对新建任务 issue 评论时 deny） | Atlas（/taskflow 编排闭环） |
| `gdformat-gdlint-mount` | PostToolUse | tool Write\|Edit × file *.gd | `gdformat-gdlint.sh` | **是**（exit 2 + stderr 直通，fail-close；含 SEE-1142 mcp-mouse-lint 追加规则） | Bachi（GDScript 代码质量） |
| `auto-pr-stop-mount` | Stop | payload stop_hook_active equals false（+ 脚本内第二道防线） | `auto-pr-on-stop.sh` | 否（自动 commit/push/draft PR；恒 fail-open 不阻塞 Stop） | Bachi（SEE-1129 活跃维护） |
| `taskstop-sidecar-finished-sync`（rules.d/taskstop-sidecar-sync.json，SEE-1624 §SPEC-018） | PostToolUse | tool TaskStop；仅明确成功且响应与请求 id 一致才写，失败/not found/非法或穿越 id 不写 | `taskstop-sidecar-sync.sh` | 否（仅将既有 sidecar meta `agent-<key>.meta.json` 的 `finished` 原子置为 `true`，保留其余字段且幂等；全程 fail-open、异常 exit 0；live 且缺 `finished` 仍由 stop-guard exit 2） | Bachi（§SPEC-018 停止事件与 meta 生命周期同步根修） |
| `stop-guard-live-subagents`（rules.d/stop-guard-subagents.json，SEE-1559 §SPEC-005） | Stop | 脚本扫描 session `subagents/*.meta.json`，存在 `finished != true` 的 sub-agent 即阻断；`stop_hook_active=true` 自守放行；载荷/目录缺失 fail-open | `stop-guard-subagents.sh` | **是**（`deny_exit_codes[2]` → 引擎 exit2 通道直通，exit 2 + stderr 阻止 Stop；脚本失败 fail-open） | Archi（SEE-1559 根因防线） |
| `stop-guard-background-tasks`（rules.d/stop-guard-background-tasks.json，SEE-1636） | Stop | 仅托管运行（`MULTICA_TASK_ID` 非空）；脚本按 Stop 载荷 `background_tasks` 判定，`type` 不含 agent 且 `status` 不在终态词表（completed/failed/killed/stopped/cancelled/exited/done/timed_out，缺失/未知按活任务计）即阻断；`stop_hook_active=true` 自守放行；载荷级 fail-open；与 sub-agent 守卫同命中时代送其指引（引擎 exitChannel 首条胜出） | `stop-guard-background-tasks.sh` | **是**（`deny_exit_codes[2]` → 引擎 exit2 通道直通，exit 2 + stderr 阻止 Stop） | Bachi（SEE-1636 本地止血防线） |
| `repo-checkout-mount` | SessionStart | payload hook_event_name equals SessionStart | `repo-checkout.sh` | 否（有 project 时自动 checkout 项目仓库并把工作分支落到目标仓，不自动 rebase、merge 或 force 共享分支；无 project 不检出，只输出手动 checkout 提示） | Bachi（SEE-1117 活跃维护） |
| `plan-mode-permission-allow`（rules.d/plan-mode-auto-allow.json） | PermissionRequest | payload permission_mode equals "plan"（字符串精确等值） | `plan-mode-allow.sh` | 否（allow 放行；非 plan 输出为空 → 透传原审批流；脚本失败 fail-open 降级手动审批） | Owner（jerry，Mac 原始裁定 2026-10-29，2026-11-03 迁入） |

说明：

- skill-check 拦截/提醒语义现由 rules-v2.json 配置化承载（§6 为 v2 when 树说明）；原 `pre-comment-skill-check.sh` 脚本与 `skill-check-rules.json` 已退役（S22 终审裁定物理删除，见迁移清单 §7.2）。
- `atlas-taskflow-*` 三个钩子仅对 `MULTICA_AGENT_NAME=Atlas` 生效（规则 agents 顶层限定），配合 /taskflow 编排闭环使用。
- `gdformat-gdlint` 的 SEE-1142 mcp-mouse-lint 追加规则实现在 `.dev/scripts/mcp-mouse-lint.sh`，通过 `PROJECT_ROOT` 定位。
- 非 hook 挂载脚本：`mcp-tool-presence.sh`（被 repo-checkout.sh 从属调用，godot-mcp 工具审计）、`godot-mcp-launch-path.lib.sh` 与 `gitlink-probe.sh`（source 库）保留原位；`gitlink-sync-hint.sh` 已随 SEE-1694 退役，`repo-checkout.sh` 不再调用。push-guard 的 gitlink 检查与 auto-pr-on-stop 的 gitlink 剥离仅服务旧基线与回退形态，在 vendored 切片形态下自动不触发，不承担二期 addon 内容红线判定；`reconcile-working-branch.sh`（Leader 手动调用，收尾时把默认分支 merge 进 shared working branch 并普通推送，冲突时人工解决后 `--continue`）位于本仓 `scripts/reconcile-working-branch.sh`（非 hook 工具，不进 hooks 部署清单）。

#### push-guard 非 push 契约与防复发（SEE-1642）

- **行为契约**：非 push Bash 载荷必须 exit 0、原样透传，且不改变任何远端 ref。`tests/test_push_guard_no_implicit_push_see1642.sh` 在本地分支领先同名 upstream 的夹具中，以本地 bare 远端全部 ref 的前后快照钉住该性质；测试不访问真实远端。
- **CI 静态门**：lint job 执行 `shellcheck -S style --include=SC2006 claude-hooks/scripts/push-guard.sh`，防止 `node -e "..."` 双引号串内的旧式反引号命令替换复发。静态门与行为回归互补，不替代行为验证。

#### repo-checkout 项目驱动检出与目标仓判定（SEE-1676）

- **触发与数据源**：`repo-checkout-mount` 在 SessionStart 调用 `repo-checkout.sh`；脚本读取任务目录的 `.multica/project/resources.json`（运行时按 issue 的单选 `project_id` 写入项目资源）。任务没有 project——文件缺失、`resources` 为空、没有 `github_repo` 资源、JSON 无法解析，或 python 不可用——时脚本早退：**不检出、不建分支、不写 metadata、不改动已有目录**，只输出一条中性提示；需要仓库时由 agent 手动执行 `multica repo checkout <仓库 URL>`。
- **有 project 的检出**：保留逐仓检出行为。首个 run 检出项目的全部 `github_repo` 资源；stale worktree 注册导致检出失败时，对该仓重试一次；目标仓首轮仍不完整时进入 Step 3，对全部资源再检出一次。
- **目标仓判定**：单一函数 `resolve_target_repo_dir` 依据 `project_title` 与 `github_repo` 资源名判定，顺序为「仓库名与 `project_title` 相等 → 仓库名以 `project_title` 为前缀 → 列表首位 `github_repo`」；多重命中取列表顺序首个，只有一个 `github_repo` 时即该仓。工作分支创建、对齐与 cd 提示三处共用这一判定；Step 1/3 的检出循环不再重写目标仓变量。现网四个 project 的列表首位均为项目自己的仓：dev-forge → `dev-forge`、godot-qa-toolkit → `godot-qa-toolkit`、godot-mcp → `godot-mcp`、KingOfLikes → `KingOfLikes-Godot`。
- **连带影响**：无 project 的任务（含 KOL 聊天会话）不再自动检出；这类任务手动 checkout 后，钩子不会代跑项目内准备（旧基线或回退形态的 submodule 物化，以及 KOL `project.godot` 生成），需要时自行完成。二期 vendored 切片随普通文件检出直接到位，不再执行 `git submodule update --init --recursive`。
- **部署与现场验证**：PR 合入不等于部署；变更生产钩子层（`~/tools/dev-forge`）须 Owner 明确授权。部署后在第一个多仓 issue run 验证：三远端 `git ls-remote --heads origin 'shared/SEE-*'` 无新增误建分支，cd 提示指向项目自己的仓；另以无 project 的任务确认不检出。
- **历史口径**：历史评审台账与 `docs/archive/` 中「写死 KOL 回退」「resources 末位仓选仓」「将使用默认仓库配置」等描述均为修复前事实，已被本节取代；dated 记录按原样保留，不作为当前行为依据。

#### merge-commit 收尾模型（SEE-1725）

- **开发与收尾的分工**：开发期间共享分支不自动跟随默认分支，只基于分支自己的 base 演进，默认分支在收尾时整合一次。收尾时分支落后默认分支或有冲突，先把默认分支 merge 进共享分支并普通推送，等新 head 的 PR CI 全绿且 base、head 未再变化后以 merge commit 合入。PR 必需检查的 strict 语义与禁止 force-push、禁止直接推送默认分支的规则不变。
- **push-guard**：不再检查当前分支是否包含最新默认分支，原 Check 3 删除，落后默认分支的分支可以普通推送。保留的检查：裸 push 直推 master/main（Check 4）、共享分支目标（Check 5）与其远端抢先预检（SC4）、sidecar lease（Check 6）、agent draft（Check 7）、dangling gitlink（Check 8），以及 `rules.d/push-guard-gates.json` 的 master 直推门与 force 门。
- **恢复提示**：命中 SC4（远端共享分支被其他 agent 抢先）时提示 `git fetch origin && git merge origin/<working_branch>`，有冲突先解决，然后重新推送；本地无未推送 commit 时另提示可以 `git reset --hard origin/<working_branch>`。force 门的 deny 文案同样改为先 merge `origin/<working_branch>` 再普通推送。两处提示都不再出现 rebase。
- **repo-checkout**：SessionStart 只把 agent 分支对齐到当前 `origin/<working_branch>` 并设置 upstream，不再 rebase、merge 或 force-push 共享分支，也不再写 `blocked_reason` 与 `waiting_on`。未推送提交保护、dirty 工作区 stash/pop、detached HEAD 守卫与 `.cc-aligned-*` marker 不变。
- **auto-pr-on-stop**：推送被远端抢先拒绝后，重试由 rebase 改为 `git merge --no-edit origin/<working_branch>`；merge 冲突则 `git merge --abort` 并报告推送失败。
- **收尾脚本**：`scripts/reconcile-working-branch.sh <working_branch>` 由 Leader 在合并 PR 前手动调用：fetch → 从 `origin/<working_branch>` 建 `reconcile/<working_branch>` 分支 → `git merge origin/<默认分支>` → 普通推送。默认分支按仓解析（SEE-1525），不写死。退出码：`0` 成功；`1` merge 冲突或分支已有中间态，保留 `reconcile/<working_branch>`，在该分支上解决冲突并完成 merge 提交后运行 `--continue <working_branch>`；`2` 推送被拒（non-FF），普通模式已清理分支、重跑脚本即可，`--continue` 模式保留分支与人工解冲突提交、重跑 `--continue` 追赶；`3` 其他错误。`--continue` 遇远端抢先时先 merge 最新 `origin/<working_branch>` 再重推，人工解冲突提交不丢。
- **测试**：`tests/test_see1725_push_guard.sh` 覆盖 push-guard 与 gates 文案，`tests/test_see1725_deferred_merge.sh` 覆盖 repo-checkout 停用、收尾脚本与 auto-pr-on-stop 重试。
- **历史口径**：历史评审台账、`docs/archive/` 与 `hooks-v2-migration-map.md` 中的 auto-rebase、`--force-with-lease` 与 rebase 恢复提示均为 SEE-1725 前的事实，已被本节取代；dated 记录按原样保留，不作为当前行为依据。

#### Stop 后台任务守卫使用说明

- **用途**：`stop-guard-background-tasks` 在 Multica 托管运行结束回合时，阻止仍有未结束非 agent 后台任务的 Stop，避免控制通道随回合关闭后，后续工具调用被冒充用户的取消文案打断。
- **生效范围**：仅在 `MULTICA_TASK_ID` 非空的托管运行、Stop 时点生效；交互式会话直接放行。只处理 `background_tasks` 中 `type` 不含 `agent` 且 `status` 非终态的任务，状态缺失或未知按未结束计；载荷级异常 fail-open。
- **每回合只拦一次**：首次命中以 exit 2 阻断并给出处置指引；`stop_hook_active=true` 时脚本自守放行。被拦后须在当前回合内前台等待并读取输出，完成收尾再结束；卡死任务先 `TaskStop`。
- **常驻服务例外**：用户明确要求回合结束后继续常驻的服务属于例外；写清常驻交接说明（地址、日志、停止方式）后即可结束回合。
- **与 sub-agent 守卫并存**：`stop-guard-live-subagents` 继续负责 agent 型任务，本守卫负责其余后台任务，二者不合并、互不替代。双命中时本守卫调用既有守卫脚本并附其原始指引，两段指引都送达模型；仅 sub-agent 存活时仍由既有守卫单独处理。
- **回滚**：生产引擎侧删除 `claude-hooks/scripts/stop-guard-background-tasks.sh` 与 `claude-hooks/unified/rules.d/stop-guard-background-tasks.json`，或将规则 `enabled` 置为 `false`；不需要修改 `settings.json`。

### 5.2 已退役钩子（勿再引用）

以下在 v2 收敛中退役；物理删除裁定见迁移对照清单 §7.2（执行归属 Atlas 收尾批）：

| 对象 | 退役背景 |
|-------|----------|
| `rebase`（alias + 脚本） | 首次工作前自动 rebase；SEE-1185 F1 清理 |
| `revy-testing-reminder`（独立脚本，v1） | 职责并入规则引擎；v2 中为 rules-v2.json 配置化规则 |
| `mem-search-context`（v1） | 已删（/mem-search 上下文注入） |
| `doc-reminder`（独立脚本，v1） | 已删；同名规则曾以 `enabled: false` 形态保留于 rules-v2.json，SEE-1388 SPEC-004（fingerprint b9361f0c8695）按死规则裁定物理删除 |
| `pre-comment-skill-check.sh` + `skill-check-rules.json`（v1） | 14 条规则配置化入 rules-v2.json 后退役；P4 部署面下线，仓库文件待物理删除 |
| `tscn-tres-guard.sh`（v1 脚本） | 规则配置化入 rules-v2.json（文案 verbatim 保真）后退役；P4 部署面下线，仓库文件待物理删除 |
| desugar.js / engine v1 兼容层（desugar 双读 + v1_compat 键） | P4 收敛删除（S18） |

> v1→v2 迁移逐规则等价依据见 `docs/hooks-v2-migration-map.md`（§6.1 逐规则对照 + 六轮 QA 核验记录）。

---

## 6. skill-check 规则（v2 when 树）

v2 下 skill-check 语义由统一引擎承载：规则声明在 `unified/rules-v2.json`，求值链 = `on`（时点）→ `agents`（include/except 顶层白名单）→ `when`（op 树，缺省恒真）→ `one_shot{scope}`（per-run 幂等 sentinel）→ `action`（deny / context）。

### 6.1 when 词表（v2）

| op | 语义 | 示例 |
|------|------|------|
| `tool` | tool_name 匹配（`in` 多值） | `{"op":"tool","in":["Bash"]}` |
| `file` | file_path glob 匹配（`patterns` 多值） | `{"op":"file","patterns":["*.gd"]}` |
| `command` | Bash 命令段匹配（`scope:current` + `keyword`/`pattern`，`has_flag`） | `{"op":"command","scope":"current","keyword":"multica issue comment add"}` |
| `content` | 正文内容正则匹配（--content-file→--content→tool_input.content 链） | `{"op":"content","pattern":"..."}` |
| `payload` | 载荷字段读取（单值 `equals`/`isSet`；`equals` 为字符串时精确等值，如 plan-mode 门控的 `permission_mode`） | `{"op":"payload","path":"stop_hook_active","equals":false}`、`{"op":"payload","path":"permission_mode","equals":"plan"}` |
| `branch` | 当前分支匹配（`in` 多值，可 `not` 包裹） | `{"op":"branch","in":["main","master"]}` |
| `used_skill` | 会话已用 skill 判定 | `{"op":"used_skill","in":["doc-edit"]}` |
| 逻辑组合 | `all` / `any` / `not`（args 递归） | `{"op":"not","arg":{...}}` |

> 语义钉（S17 裁定）：payload op 仅支持单值 equals/isSet，多值匹配不支持、靠 `on.in` 兜底。完整词表与求值语义见 SEE-1329 定稿计划 `hook-framework-plan.md`。

### 6.2 与 v1 bash_executed 算子的对照

v1 `pre-comment-skill-check.sh` 的 `bash_executed`（`keyword`/`pattern`/`command`/`exclude` 参数，含 heredoc/数据区段误匹配问题与 SEE-663 精确化）在 v2 中由 `command` op 等价承载：`scope:current` 限定当前调用命令段、`keyword`/`pattern` 匹配参数区段、命令名锚定由 op 实现内建。逐规则翻译对照见迁移清单 §6.1（13 条规则逐条等价结论）。

**v1 历史参考（已退役）**：v1 规则文件 `skill-check-rules.json` 的 `used` / `bash_executed` / `and`/`or`/`not` 算子说明、`command`/`exclude` 参数行为（SEE-663）、keyword vs command 对比表——见本文档历史版本（git log `6aa2c1bd`），此处不再展开。
## 7. hookSpecificOutput JSON 输出规范

### 7.1 基本格式

所有通过 hook 向 agent 注入上下文的脚本，stdout **仅**输出以下 JSON（不再透传原始 stdin）：

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "additionalContext": "注入给 agent 的上下文内容"
  }
}
```

### 7.2 hookEventName 为必需字段

| 字段 | 说明 |
|------|------|
| `hookEventName` | **必须**。值为当前触发的事件名（`PreToolUse` / `PostToolUse` / `Stop` / `SessionStart` 等）。若缺少此字段，CC 会丢弃整个输出，agent 看不到注入内容。 |
| `additionalContext` | 注入到 agent 上下文中的文本内容。支持 `\n` 换行。 |

### 7.3 与旧模式的对比

| 模式 | 实现方式 | 状态 |
|------|---------|------|
| **hookSpecificOutput JSON（推荐）** | `printf '{"hookSpecificOutput":...}'` | 当前标准 |
| stderr + exit 2（已废弃） | `echo msg >&2; exit 2` | WSL 下不稳定，不再使用 |
| stdin 透传 + 附加内容（已废弃） | `printf '%s' "$INPUT"; echo msg` | 导致重复/无效内容 |

---

## 8. 常见坑点

### 8.1 坑点速查表

| 坑点 | 现象 | 解决方式 |
|------|------|----------|
| **JSON 转义陷阱** | `uid="uid://..."` 等含转义引号的内容用双引号字符串赋值会破坏 JSON 结构 | 用单引号包裹 HOOK_MSG：`export HOOK_MSG='...'` |
| **hookEventName 缺失** | hook 触发但 agent 上下文看不到内容 | 必须包含 `hookEventName` 字段，值与当前事件匹配 |
| **stderr exit 2 不可靠** | PostToolUse 用 stderr 输出 context，在 WSL 环境下不稳定 | 统一改用 hookSpecificOutput JSON |
| **node 依赖问题** | 用 node 解析 stdin JSON 使脚本变重，且增加外部依赖 | 改用 `sed`/`printf` 纯 bash 实现 |
| **stdin 透传重复** | 旧实现透传原始 stdin + 附加内容，导致重复/无效内容 | 仅输出 hookSpecificOutput JSON，不再透传 stdin |
| **WSL read 阻塞** | 交互式 bash 下 `cat` 读取 stdin 无法获取 EOF，hook 卡住 | 改用 `read -r -t 3` 带超时读取 |
| **UserPromptSubmit 不支持 additionalContext** | hook 触发但 agent 收不到注入的上下文 | CC 仅对 PreToolUse/PostToolUse 处理 hookSpecificOutput.additionalContext，UserPromptSubmit 忽略此字段。如需注入上下文，应使用 PreToolUse + sentinel 模式 |

### 8.2 详细说明

#### JSON 转义陷阱

**错误示例**（双引号包裹，bash 会解析 `\"`）：

```bash
# BAD：bash 将 \" 解析为字面量 \"，JSON 结构被破坏
export HOOK_MSG="uid=\"uid://xxx\""
printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}' "$HOOK_MSG"
# 实际输出：{"additionalContext":"uid=\"uid://xxx\""} → JSON 解析失败
```

**正确示例**（单引号包裹，bash 不解析内部内容）：

```bash
# GOOD：单引号内所有内容原样保留
export HOOK_MSG='uid="uid://xxx"'
printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"'"$HOOK_MSG"'"}}'
# 实际输出：{"additionalContext":"uid=\"uid://xxx\""} → 合法 JSON
```

#### hookEventName 缺失

**错误示例**：

```bash
# BAD：缺少 hookEventName
printf '{"hookSpecificOutput":{"additionalContext":"hello"}}'
```

**正确示例**：

```bash
# GOOD：包含 hookEventName
printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"hello"}}'
```

#### WSL read 阻塞

WSL 下 CC 启动 bash 可能附带 `--login -i`，交互式 shell 不会正确传递管道 EOF。`cat` 会永远等待输入。

**错误示例**：

```bash
# BAD：在 WSL 下可能永远阻塞
INPUT=$(cat)
```

**正确示例**：

```bash
# GOOD：3 秒超时自动结束
INPUT=""
while IFS= read -r -t 3 line; do
    INPUT="${INPUT}${line}"$'\n'
done
INPUT="${INPUT%$'\n'}"
```

---

*文档版本：2026-12-10（SEE-1725 §SPEC-105 merge-commit 收尾模型文档同步）*
*更新记录：SEE-1725 §SPEC-105 文档同步（2026-12-10，Archi 实施，随 PR #123 同分支交付）—— §5.1 `push-guard-mount` 行改为「Check 3 祖先门已删除，Check 4-8 保留」，`repo-checkout-mount` 行与说明补写「不自动 rebase、merge 或 force 共享分支」，收尾脚本说明改为 merge 默认分支并普通推送、冲突时 `--continue`；新增「merge-commit 收尾模型」小节，记开发与收尾分工、保留的检查、恢复提示、收尾脚本退出码、测试与历史口径。同批同步 `CLAUDE.md` 合并约定、`docs/autopilots.md` 台账合账步骤、`push-guard-gates.json` 与 `repos.json` 的政策说明文字，`docs/ci-setup-report.md` 只补注不改写。零行为：仅文档与说明文字，未改判定条件、作用域、正则、退出码或测试断言。*
*更新记录：SEE-1676 §SPEC-011 文档更新（2026-12-01，Archi 实施，随 PR #112 同分支交付）—— §5.1 补写 repo-checkout 的项目驱动检出、无 project 早退、目标仓判定（相等 → 前缀 → 首位）、工作分支三处共用、Step 1/3 不复写目标仓、连带影响与 Owner 授权部署后的现场验证；同步更新 `repo-checkout-mount` 登记行，并注明历史台账/归档中的旧回退、末位仓与旧提示均已被取代。零行为：仅文档说明，未改脚本、规则、注册或测试。*
*更新记录：SEE-1650 §SPEC-015 说明文字对齐（2026-11-28，Archi 实施）—— push-guard 脚本注释、gates 说明与 deny 文案、repos notes、CI 报告与豁免测试注释统一为“本地钩子豁免；远端 main 须经 PR、保持线性且只开 rebase merge”。零行为：仅说明文字，未改判定条件、作用域、正则、退出码或测试断言。*
*更新记录：SEE-1642 §SPEC-006 文档闭环（2026-11-27，Archi 实施）—— §5.1 增补非 push 载荷 exit 0、原样透传且不改变远端 ref 的行为契约，以及 lint job 的 SC2006 静态门；行为回归与静态门职责互补。零行为：仅文档说明补齐，未改 workflow、脚本、规则或测试。*
*更新记录：SEE-1636 §SPEC-012 文档更新（2026-11-25，Archi 实施）—— §5.1 增补 `stop-guard-background-tasks` 的用途、生效范围、单次拦截、常驻服务例外、双守卫并存与回滚说明；核对 §2.3、§5.1 登记行与脚本、规则及 runtime_artifacts 一致，登记行无需改动。零行为：仅文档说明补齐，未改规则/注册/代码/测试。*
*更新记录：SEE-1624 §SPEC-018 文档复核（2026-11-24，Archi 实施）—— §2.3 补登 `rules.d/taskstop-sidecar-sync.json` 配置真源；§5.1 明确真实 sidecar 命名、成功/失败写入边界、fail-open 及与 stop-guard 的关系；`bootstrap/hooks-registration.json` 的 runtime_artifacts 已登记脚本与规则，本次复核未改该清单。零行为：仅文档描述补齐，未改规则/注册/代码/测试。*
*更新记录：SEE-1621 文档复核（2026-11-23，Archi 实施，Atlas 派单）—— 现役文档与真源最终一致性核对：§2.3 plan-mode 行「HOOK_POINTS 第 10 时点」更正为「第 11 时点」（PostCompact 插入第 10 位、PermissionRequest 顺延为第 11）；§1.3 引擎求值动作清单补 `pending_set`/`pending_context`，与 rules-v2.json 实际支持的 6 个 action op 及 §2.3 表述对齐。零行为：仅文档一致性修订，未改规则/注册/代码/测试。*
*更新记录：SEE-1621 R3（2026-11-23，Bachi 实施，Owner 批准方案一）—— Owner 重裁多次 compact 语义：钩子目标是「每次压缩后让 agent 重新恢复流程」，而非「每 issue 一次性」。`atlas-postcompact-arm` 移除 R2b 的 `one_shot.ids=[MULTICA_AGENT_NAME,HOOK_ISSUE_ID]`，每次 PostCompact 均触发并以覆盖模式写同一 key+session pending（两次 compact 间无工具调用时单标记）；`atlas-postcompact-deliver` 不变（无 one_shot、存在才消费、消费即删）。窗口 = compact→下一个 PreToolUse 提醒一次→同窗口不重复→下一次 compact 重新可提醒；此前 agent+issue 全局一次性判据被本项取代（R2b 的 arm 哨兵形态随 one_shot 移除消失）。测试 test_postcompact_delivery.sh 重写为 per-compact 语义（34 断言：重臂再提醒、覆盖式单标记、消费即清、无残留、保留 Harti 90e47f0 无 session 拒写/拒消费补强）；§5.1/usage-rules §1.4 同步。§SPEC-014 三入口零 diff 保持。*
*更新记录：SEE-1621 R2c（2026-11-23，Bachi 实施，Owner 清理令/§SPEC-014）—— 最终树只保留有效路径：①移除不可达旧规则 `atlas-postcompact-reminder`（PostCompact additionalContext 不被 CC 消费，QA 实测到达 0/6；其唯一效力证明即 §SPEC-008 失败事实，保留该规则属无效路径）及其独立测试 test_postcompact_atlas_reminder.sh（由 test_postcompact_delivery.sh 承接有效判据）；②移除 PreCompact 试验残留：hook-wrapper.sh `HOOK_EVENT_NAME` 透传、dispatcher.sh PreCompact 直通分支、unified-hook.sh 空 stdout 抑制、engine.js PreCompact 纯 stdout 分支（全部为 §SPEC-010/011 obsolete 路线的载体，回退至 R1 前形态）；③test_v2_unified_engine_p0.sh PreCompact 断言回退常规 additionalContext 通道；④§2.3 规则数 16→15（6 deny + 7 context + 2 pending）、§5.1 移除旧规则行；usage-rules §1.4 同步。补投有效路径（arm one_shot horizon → deliver 消费即清）零改动。*
*更新记录：SEE-1621 R2b（2026-11-23，Bachi 实施，Owner 纠正）—— Owner 明确补投 reminder 为一次性、horizon 与其他 reminder 钩子同型：`atlas-postcompact-arm` 增配 `one_shot.ids=[MULTICA_AGENT_NAME,HOOK_ISSUE_ID]`（同 agent+issue 首次 compact 记账后不再重臂/不再提醒，不同 issue 独立；窗口 env 缺失 fail-open 跳过，与其他 reminder 同语义）。`atlas-postcompact-deliver` 保持无 one_shot——引擎在规则命中时即写 one_shot 哨兵且先于 pending 判定，deliver 若携带会被该 issue 压缩前的任意 PreToolUse 永久禁用；一次性语义由 arm horizon + `pending_context` 消费即清共同保证，首次消费后无残留 pending。原 R2「连续 compact 各可再补投」被 Owner 裁定取代。测试 test_postcompact_delivery.sh 重写为 horizon 语义（同 agent+issue 第二次 compact 不提醒 / 不同 issue 独立 / 无残留 pending / horizon env 缺失 fail-open / 既有契约不回退，30 断言）；§5.1 两行与 usage-rules §1.4 同步。*
*更新记录：SEE-1621 R2（2026-11-23，Bachi 实施，Owner 改定补投路线）—— Owner 判定 PreCompact stdout 仅「指导摘要生成」不等于压缩后强制提醒，Spec 切至补投路线（§SPEC-012，§SPEC-010/011 obsolete）：移除 `atlas-precompact-summary`；新增 `atlas-postcompact-arm`（PostCompact × [Atlas]，`pending_set` 按 session 记账）与 `atlas-postcompact-deliver`（PreToolUse 任意工具 × [Atlas]，`pending_context` 消费并 additionalContext 注入完整提醒，消费即清）；validator 新增 `pending_set`/`pending_context` action op（时点约束：PostCompact / PreToolUse；key 必填、pending_context message 必填）；引擎实现 session 级 pending 标记写入/消费/超龄 GC（`<state>/pending-<key>-<session>`，无 session 拒写防串扰）。保留 PreCompact 空 stdout 防污染契约（hook-wrapper 透传 HOOK_EVENT_NAME、dispatcher/entry 不回显 payload）。§2.3 规则数 15→16（6 deny + 8 context + 2 pending）、§5.1 两行新规则；测试新增 tests/test_postcompact_delivery.sh（真实链：记账→下一 PreToolUse 补投一次、无 compact 不触发、连续 compact 重臂、非 Atlas 隔离、session 隔离、跨 repo、任意工具、PostCompact 旧契约不回退、PreCompact 空 stdout）；validator 矩阵扩至 6 action op 并补 pending 参数用例；see764 规则数 16/context 8；hooks-usage-rules.md 补补投通道语义。*
*更新记录：SEE-1621 R1（2026-11-23，Bachi 实施）—— §SPEC-008 实机失败（CC 2.1.329 不消费 PostCompact additionalContext，QA 6 次真实 compact 到达 0/6）后按 Owner 批准的 PreCompact 试验路线新增可达通道：rules-v2.json 新增 `atlas-precompact-summary`（PreCompact × [Atlas]、无 when/repo 过滤、无 one_shot、context 非阻断，文案同 PostCompact 规则）；引擎 `context` 在 PreCompact 时点改以**纯 stdout** 输出（官方契约：PreCompact 退出 0 时 stdout 即压缩摘要指令），无命中保持空 stdout；`hook-wrapper.sh` 透传 `HOOK_EVENT_NAME`，`dispatcher.sh` 对 PreCompact 原样直通引擎输出并**禁止 payload 回显**（修复既有污染：此前无命中时 dispatcher 会把 payload JSON 当摘要指令输出给 CC）；`unified-hook.sh` 同语义抑制空命中回显。§2.3 规则数 14→15、§5.1 新增该规则行；测试新增 tests/test_precompact_atlas_summary.sh（真实链 wrapper→dispatcher→entry→engine：纯文本通道、非 Atlas 空 stdout、跨仓库、重复 compact、PostCompact 契约不回退）并同步 test_v2_unified_engine_p0.sh（PreCompact 断言改纯 stdout）/ test_see764_unified_engine_regression.sh（规则数 15 = 6 deny + 9 context）；hooks-usage-rules.md §1.4 补 PreCompact 摘要指令语义。PostCompact 挂载支持保留不变。*
*更新记录：SEE-1621 code（2026-11-22，Bachi 实施）—— validate-rules.js HOOK_POINTS/NO_TOOL_PAYLOAD 增至 11 时点（新增 PostCompact：压缩完成后触发，matcher manual/auto，载荷含 trigger/compact_summary，无决策控制位，context 注入与 PreCompact 同型）；bootstrap/hooks-registration.json hook_points 同步 11；rules-v2.json 新增 atlas-postcompact-reminder（agents include [Atlas]、无 when/repo 过滤全仓生效、无 one_shot 每次压缩重提醒、context 非阻断，文案覆盖压缩事实 / /task-explore / /recall owner-order + 页面 ID kp-cb6e073b333974583acdc872916438ff / Leader /task-run）；§1/§2/§2.3/§5.1 时点计数 10→11 与规则数 13→14 同步；测试新增 tests/test_postcompact_atlas_reminder.sh（真实引擎行为：Atlas 隔离、跨仓库命中、同 session 重复提醒、无 deny、他事件不误触发）并同步 validator.test.mjs / test_v2_installer_p0.sh / test_hook_registration_see270.sh / test_v2_unified_engine_p0.sh / test_see764_unified_engine_regression.sh 时点与数量断言；hooks-usage-rules.md 补 PostCompact 载荷语义。*
*更新记录：SEE-1621 tidy（2026-11-22，Refacty 实施）—— §5 导语 settings unified-hook 注册计数 10→11（本批 code 漏同步的现役计数，维护条款「二者不一致视为文档缺陷」；声明真源 `bootstrap/hooks-registration.json` 已为 11 时点）。零行为：仅文档计数字。*
*更新记录：SEE-1559 tidy 补充轮（2026-11-10，Leader 裁定 O4/O5）—— §2.3「规则配置真源」表补登 `rules.d/push-guard-gates.json`（存量缺口）与 `rules.d/stop-guard-subagents.json` 两行；stop-guard-subagents.json version_note 失实依据更正（when-ops.js payload 分支实读语义：equals:false 对缺省字段 undefined/null/false 视为未置位命中，非「求值不稳」；脚本内自检为权威道的设计不变）。零行为：仅文档表行与注释文字。*
*更新记录：SEE-1559 tidy（2026-11-10）—— §5.1 表补登 stop-guard-live-subagents 行（rules.d/stop-guard-subagents.json，Stop 时点 sub-agent 存活防线，Archi 实施）；同步 bootstrap/hooks-registration.json runtime_artifacts 登记 `scripts/stop-guard-subagents.sh` 与 `unified/rules.d/stop-guard-subagents.json`（维护条款「规则增删须与本表 + hooks-registration.json 同步」）。零行为：仅文档与清单登记，未改规则配置/脚本/引擎。*
*更新记录：SEE-1527 修复轮（2026-11-05）—— push-guard gates belt 豁免去字面量化：旧「命令串含 `/dev-forge` 子串」锚点路径敏感（dev-forge 检出目录名不含字面量时 KOL/gqt 会话合法 push 被跨仓误拦，生产可达），改为 push 有效目标仓 origin URL ∈ 注册表 devforge 项判定（repo op `target:"push"`：段内 `-C <dir>` 优先、其次前置 cd 链、否则会话 cwd；多 push 段 all 口径；任一目标不可解析即不豁免，保守方向 = 门禁照常）。配套：validate-rules.js repo target 值域校验 + variantOf 映射 cmd-cur；§5.1 两行条件列同步；测试 test_push_guard_devforge_exempt.sh B8 家族重锚（allow/deny 两侧对照、断言与套件检出位置解耦）*
*更新记录：SEE-1516 子步骤 D（2026-11-04）—— §SPEC-016~020：§5.1 表补登 push-guard-master-gate / push-guard-force-push-gate 两条 deny 行（rules.d/push-guard-gates.json，E1 Owner「方案一 + B」单轨终态）并把 skill-check block ×4 / remind ×5 聚合行展开为逐字规则名（§SPEC-019 机器判据前提）；rules.d 全规则补登 owner/blocking（governance 面扩至 rules.d，validate-rules.js 按路径判定 rules-v2+rules.d，--governance/--no-governance 显式旗标）；4 处 hooks-registration.json 引用改指 bootstrap/ 实际位置；§4 hook-wrapper 日志行删恒空 tool= 字段（CC 不注入 TOOL_NAME，工具名观测面归引擎侧 firelog）；新增 CI 门 tests/test_hooks_5_1_registration.sh（governance 校验 + 规则名 ⊆ §5.1 断言，故意删行 CI 红）*

*更新记录：2026-11-03 — plan-mode-permission-allow 迁移（Owner 指令，源 = Mac 全局 settings 的 PermissionRequest jq 一行式钩子，原始裁定 2026-10-29）：HOOK_POINTS 增至 10 时点；§2.3 新增 rules.d/plan-mode-auto-allow.json 行；§5.1 清单新增该规则；§6.1 payload op 补字符串精确等值语义（plan-mode 门控前提）；§1/§2 时点计数同步 10。引擎侧配套：validate-rules.js HOOK_POINTS + when-ops.js payload 字符串 equals + scripts/plan-mode-allow.sh（协议 stdout 直通）；测试 tests/test_plan_mode_permission_allow.sh*
*更新记录：SEE-1330 S22 终审 — 全文按 v2 终态重写：§1 调用链改为「wrapper → dispatcher（仅 unified-hook，全局优先）→ unified-hook.sh → engine.js 配置驱动 / run_script 挂载」；§2.1 配置快照改为 9 时点 × matcher `*` 统一注册 + 声明式注册真源（hooks-registration.json），新增 §2.3 规则配置真源；§4.1 dispatcher 代码更新为单 alias case；§5 清单改挂载/规则视角（规则配置与挂载 lane 为同步对象），§5.2 退役清单含 v1 死文件（待物理删除裁定见迁移清单 §7.2）；§6 重写为 v2 when 词表（v1 bash_executed 算子历史参考降级）*
*更新记录：SEE-1185 F2 — §5 清单表按全局 settings.json 实际 11 个注册项重写（六列含是否阻断/owner），清除 rebase / revy-testing-reminder / mem-search-context / doc-reminder 四个已删钩子残留；补入 mention-check / skill-check(-post) / atlas-taskflow-\* 现役钩子；附「本表与 settings.json 同步更新」维护条款。§2.1 配置示例、§4.1 dispatcher 代码、§4.2 搜索顺序、§4.4 维护条款同步对齐 F1（rebase 死路由清理、双副本以 repo 为真源）与 F4（约定式路由）改动*
*更新记录：SEE-781 firelog 路径从全局 `~/.claude/hook-fire.log` 改为仓库级 `.claude/hook-fire.log`（hook-wrapper.sh 动态检测 + dispatcher.sh 复用 PROJECT_ROOT），非仓库场景回退全局路径*
*更新记录：SEE-663 新增 skill-check 条件算子文档（bash_executed 的 command/exclude 参数）*
*历史记录：SEE-282 钩子修复经验沉淀 — 新增 hookSpecificOutput 规范、常见坑点章节（revy-testing-reminder 独立脚本已下线，见 §5.2）*
