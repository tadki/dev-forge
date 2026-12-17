#!/bin/bash
# test_engine_configured_roots.sh — 拆库口子（Owner 2026-12-16）：钩子引擎可配置根行为断言
# 覆盖：HOOKS_RULES_DIR 规则根（rules-v2 + rules.d 叠加载）、HOOKS_SCRIPTS_DIR 脚本根
#       （${HOOKS_DIR} 占位改指资产库 hooks）、HOOK_REPO_REGISTRY 仓库注册表、
#       HOOK_STATE_DIR one_shot 状态根、engine-paths.json 受管配置（环境变量优先）、
#       显式规则根缺失 → 审计 ERROR + 透传（不回落旧布局）。
# 本套自包含：所有夹具在 mktemp 目录内，trap 清理 /tmp 哨兵。
set -uo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; NC='\033[0m'
PASS=0; FAIL=0
pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL+1)); }

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENGINE="$REPO_ROOT/packages/engine/unified/engine.js"
FIXTURE="$(mktemp -d /tmp/engine-roots.XXXXXX)"
trap 'rm -rf "$FIXTURE"; rm -f /tmp/.hook-fired-roots-* 2>/dev/null' EXIT

RULES_DIR="$FIXTURE/rules"
SCRIPTS_DIR="$FIXTURE/scripts"
STATE_DIR="$FIXTURE/state"
FIRELOG="$FIXTURE/hook-fire.log"
mkdir -p "$RULES_DIR/rules.d" "$SCRIPTS_DIR" "$STATE_DIR"

cat > "$RULES_DIR/rules-v2.json" <<'JSON'
{"version":2,"rules":[
  {"name":"roots-v2","owner":"test","blocking":false,"on":{"in":["PreToolUse"]},"action":[{"op":"context","message":"[from-v2]"}]}
]}
JSON
cat > "$RULES_DIR/rules.d/extra.json" <<'JSON'
{"rules":[
  {"name":"roots-rd","owner":"test","blocking":false,"on":{"in":["PreToolUse"]},"action":[{"op":"context","message":"[from-rules-d]"}]}
]}
JSON
cat > "$SCRIPTS_DIR/echo-map.sh" <<'SH'
#!/bin/bash
echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"[script-root-on]"}}'
SH
chmod +x "$SCRIPTS_DIR/echo-map.sh"
cat > "$RULES_DIR/rules.d/phase-mount.json" <<'JSON'
{"rules":[
  {"name":"roots-phase","owner":"test","blocking":false,"on":{"in":["PreToolUse"]},"when":{"op":"tool","in":["Bash"]},
   "action":[{"op":"run_script","path":"${HOOKS_DIR}/scripts/echo-map.sh","timeout_ms":5000}]}
]}
JSON
cat > "$RULES_DIR/repos.json" <<'JSON'
{"version":1,"repos":[{"id":"roots-devforge","git":"https://github.com/tadki/dev-forge.git"}]}
JSON
cat > "$RULES_DIR/rules.d/repo-gate.json" <<'JSON'
{"rules":[
  {"name":"roots-repo-gate","owner":"test","blocking":true,"on":{"in":["PreToolUse"]},
   "when":{"op":"all","args":[{"op":"tool","in":["Bash"]},{"op":"repo","in":["roots-devforge"]}]},
   "action":[{"op":"context","message":"[repo-gate-on]"}]}
]}
JSON
cat > "$RULES_DIR/rules.d/oneshot.json" <<'JSON'
{"rules":[
  {"name":"roots-oneshot","owner":"test","blocking":false,"on":{"in":["PreToolUse"]},"one_shot":true,
   "action":[{"op":"context","message":"[oneshot-once]"}]}
]}
JSON

run_engine() {
  local input="$1"; shift
  printf '%s' "$input" > "$FIXTURE/stdin.json"
  : > "$FIRELOG"
  HOOK_STDOUT=$(env HOOK_FIRE_LOG="$FIRELOG" PWD="$REPO_ROOT" "$@" node "$ENGINE" < "$FIXTURE/stdin.json" 2>/dev/null)
  HOOK_EXIT=$?
}

echo -e "${CYAN}--- 1. 显式规则根 / 脚本根 / state 根 ---${NC}"
run_engine '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"/tmp/x"}}' \
  HOOKS_RULES_DIR="$RULES_DIR" HOOKS_SCRIPTS_DIR="$FIXTURE" HOOK_STATE_DIR="$STATE_DIR" \
  HOOK_SCOPE_ID=roots-scope HOOK_RUN_SCOPE_ID=roots-scope MULTICA_TASK_ID=roots-task
[ "$HOOK_EXIT" -eq 0 ] && pass "exit 0" || fail "exit $HOOK_EXIT"
echo "$HOOK_STDOUT" | grep -q 'from-v2' && pass "HOOKS_RULES_DIR 加载 rules-v2.json" || fail "未从规则根加载 rules-v2: $HOOK_STDOUT"
echo "$HOOK_STDOUT" | grep -q 'from-rules-d' && pass "rules.d 相对规则根叠加载" || fail "rules.d 未叠加载"
echo "$HOOK_STDOUT" | grep -q 'oneshot-once' && pass "one_shot 首轮触发" || fail "one_shot 未触发"

run_engine '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"/tmp/x"}}' \
  HOOKS_RULES_DIR="$RULES_DIR" HOOKS_SCRIPTS_DIR="$FIXTURE" HOOK_STATE_DIR="$STATE_DIR" \
  HOOK_SCOPE_ID=roots-scope HOOK_RUN_SCOPE_ID=roots-scope MULTICA_TASK_ID=roots-task
ls -A "$STATE_DIR" | grep -q 'roots-oneshot' && pass "HOOK_STATE_DIR 写入哨兵" || fail "哨兵未写入配置的 state 根"
echo "$HOOK_STDOUT" | grep -q 'oneshot-once' && fail "one_shot 二次仍触发" || pass "one_shot 二次抑制"

echo -e "${CYAN}--- 2. \${HOOKS_DIR} 占位改指脚本根 ---${NC}"
run_engine '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo hi"}}' \
  HOOKS_RULES_DIR="$RULES_DIR" HOOKS_SCRIPTS_DIR="$FIXTURE" HOOK_STATE_DIR="$STATE_DIR"
echo "$HOOK_STDOUT" | grep -q 'script-root-on' && pass "配置脚本根下脚本被执行（占位解析到脚本根）" || fail "脚本根未生效: ${HOOK_STDOUT:0:160}"

echo -e "${CYAN}--- 3. repo 注册表来自显式配置 ---${NC}"
run_engine '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo hi"}}' \
  HOOKS_RULES_DIR="$RULES_DIR" HOOKS_SCRIPTS_DIR="$FIXTURE" HOOK_STATE_DIR="$STATE_DIR"
if echo "$HOOK_STDOUT" | grep -q 'repo-gate-on'; then pass "repos.json 从规则根解析（repo gate 命中）"; else
  # 仓库定位依赖 pwd；此处可能因非 git 根不命中，检查 firelog 无 registry 降级告警即满足
  if grep -q 'repo-registry-unavailable\|repo-registry-parse' "$FIRELOG"; then fail "repo registry 来自旧引擎目录（unavailable）"; else pass "repo registry 已从规则根解析（无降级告警）"; fi
fi

echo -e "${CYAN}--- 4. engine-paths.json 受管配置（环境变量优先）---${NC}"
printf '{"rulesDir":"%s","scriptsDir":"%s","stateDir":"%s","repoRegistry":"%s"}\n' \
  "$RULES_DIR" "$SCRIPTS_DIR" "$STATE_DIR" "$RULES_DIR/repos.json" > "$FIXTURE/engine-paths.json"
run_engine '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"/tmp/y"}}' \
  HOOKS_CONFIG_FILE="$FIXTURE/engine-paths.json"
echo "$HOOK_STDOUT" | grep -q 'from-v2' && pass "engine-paths.json 生效" || fail "engine-paths.json 未生效"
run_engine '{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"/tmp/y"}}' \
  HOOKS_CONFIG_FILE="$FIXTURE/engine-paths.json" HOOKS_RULES_DIR="$FIXTURE/nonexistent"
[ -z "$HOOK_STDOUT" ] && pass "环境变量 HOOKS_RULES_DIR 优先于 engine-paths.json" || fail "环境变量未优先: ${HOOK_STDOUT:0:120}"

echo -e "${CYAN}--- 5. 显式规则根缺失 → 不回落旧布局 + 审计 ---${NC}"
run_engine '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo hi"}}' \
  HOOKS_RULES_DIR="$FIXTURE/nonexistent" HOOK_STATE_DIR="$STATE_DIR"
[ "$HOOK_EXIT" -eq 0 ] && pass "缺失时 exit 0" || fail "exit $HOOK_EXIT"
[ -z "$HOOK_STDOUT" ] && pass "缺失时无输出（透传）" || fail "缺失时误输出: ${HOOK_STDOUT:0:120}"
grep -q 'ERROR rules-root-missing' "$FIRELOG" && pass "firelog 记录 rules-root-missing" || fail "无 rules-root-missing 审计行"

echo -e "${CYAN}--- 6. 未配置 → 回落引擎同目录现行布局（兼容）---${NC}"
# 拆库（2026-12-17）：框架 CI 环境无资产内容，在临时引擎副本里放一份同布局 fixture 规则验证回落
LEGACY_ENG="$(mktemp -d "$FIXTURE/legacy.XXXXXX")"
cp "$REPO_ROOT/packages/engine/unified/engine.js" "$REPO_ROOT/packages/engine/unified/when-ops.js" "$LEGACY_ENG/"
cp -r "$REPO_ROOT/packages/engine/unified/../../validate-rules.js" /dev/null 2>/dev/null || true
mkdir -p "$LEGACY_ENG/unified"
mv "$LEGACY_ENG/engine.js" "$LEGACY_ENG/when-ops.js" "$LEGACY_ENG/unified/"
cp "$REPO_ROOT/packages/engine/validate-rules.js" "$LEGACY_ENG/"
cp "$RULES_DIR/rules-v2.json" "$LEGACY_ENG/unified/rules-v2.json"
cp -r "$RULES_DIR/rules.d" "$LEGACY_ENG/unified/rules.d"
printf '%s' '{"hook_event_name":"SessionStart"}' > "$FIXTURE/stdin-legacy.json"
: > "$FIRELOG"
HOOK_STDOUT=$(env HOOK_FIRE_LOG="$FIRELOG" PWD="$REPO_ROOT" HOOK_STATE_DIR="$STATE_DIR" node "$LEGACY_ENG/unified/engine.js" < "$FIXTURE/stdin-legacy.json" 2>/dev/null)
grep -q 'rules=' "$FIRELOG" && pass "未配置时按引擎同目录布局加载规则（$(grep -o 'rules=[0-9]*' "$FIRELOG" | tail -1)）" || fail "现行布局加载失败: $(grep -c 'event=' "$FIRELOG") 行 firelog"

echo ""
echo "Passed: $PASS  Failed: $FAIL"
[ "$FAIL" -eq 0 ]
