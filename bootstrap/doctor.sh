#!/bin/bash
# doctor.sh - repeatable health check for the dev-forge hooks chain (SEE-1429 Phase 2).
# ① 注册路径可达且解析到本检出 ② engine 自测（rules validate + dry-run when 求值）
# ③ rules schema 校验（validate-rules.js） ④ 旧全局部署位引用残留扫描
# ⑤ settings 注册一致性（registry-patch verify）
set -uo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SELF_DIR/.." && pwd)"
SETTINGS="${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}"
# 拆库口子（Owner 2026-12-16）：引擎机制在 packages/engine/；内容根取 engine-paths.json（assets/rules/scripts）
ENGINE_DIR="$REPO_ROOT/packages/engine"
ENGINE_PATHS="$ENGINE_DIR/engine-paths.json"
ASSETS_ROOT="$(node -e "try{const p=require('$ENGINE_PATHS');process.stdout.write(p.scriptsDir||'')}catch(e){}" 2>/dev/null)"
ASSETS_RULES="$(node -e "try{const p=require('$ENGINE_PATHS');process.stdout.write(p.rulesDir||'')}catch(e){}" 2>/dev/null)"
RULES_ROOT="${ASSETS_RULES:-$REPO_ROOT/claude-hooks/unified}"

PASS=0; FAIL=0
ok()  { echo "  [PASS] $1"; PASS=$((PASS+1)); }
bad() { echo "  [FAIL] $1"; FAIL=$((FAIL+1)); }

echo "=== dev-forge doctor ==="

# ① runtime artifacts exist within this checkout
echo "--- 1. runtime artifacts reachable in this checkout"
while IFS= read -r art; do
  [ -z "$art" ] && continue
  path="$ENGINE_DIR/${art#\$\{HOOKS_DIR\}/}"
  if [ -e "$path" ]; then ok "$art"; else bad "$art MISSING"; fi
done < <(node -e "const m=require('$REPO_ROOT/bootstrap/hooks-registration.json');for(const a of m.runtime_artifacts)console.log(a)")

# ② engine dry-run when evaluation
echo "--- 2. engine dry-run"
OUT=$(printf '%s' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"echo doctor-probe"}}' | \
  HOOK_STATE_DIR="$(mktemp -d)" PROJECT_ROOT="$REPO_ROOT" node "$ENGINE_DIR/unified/engine.js" 2>&1)
EC=$?
[ "$EC" -eq 0 ] && ok "engine exit 0 (dry-run)" || bad "engine exit $EC: $OUT"

# ③ rules schema validation
echo "--- 3. rules schema"
if node "$ENGINE_DIR/validate-rules.js" "$RULES_ROOT/rules-v2.json" >/dev/null 2>&1; then
  ok "rules-v2.json VALID"
else bad "rules-v2.json INVALID"; fi
if node "$ENGINE_DIR/validate-rules.js" "$RULES_ROOT/rules.d/runscript-mounts.json" >/dev/null 2>&1; then
  ok "runscript-mounts.json VALID"
else bad "runscript-mounts.json INVALID"; fi

# ④ legacy global-position reference residue
echo "--- 4. old global-position references"
HITS=$(grep -rn 'HOME/\.claude/hooks\|/home/[^ ]*/\.claude/hooks' "$REPO_ROOT/claude-hooks" "$REPO_ROOT/bootstrap" "$REPO_ROOT/launch" "$REPO_ROOT/adapters" 2>/dev/null | grep -v ':\s*#' | grep -v ':#!' | wc -l)
if [ "$HITS" -eq 0 ]; then ok "no legacy global-position references"; else bad "$HITS legacy references remain"; fi

# ④b KOL 标识符零残留（SEE-1429 §6 判据）+ KOL 检出路径字面量（修订 B）
echo "--- 4b. legacy KOL identifiers & checkout-path literals"
KOL_PAT="KOL""_REPO_ROOT\|king""oflikes\|KOL_""SERVICE"
# SEE-1430：docs/archive/hooks-old-* 为退役部署位快照，KOL 字面量是历史固有内容
# （同 dev-forge-migration-plan.md 豁免先例 4187548），不参与零残留扫描。
# ledger/ 同豁免（§SPEC-016）：迁移来的历史台账记录的是检查当时的路径原文，改史即毁证。
HITS2=$(grep -rn --exclude=doctor.sh --exclude=dev-forge-migration-plan.md --exclude-dir='hooks-old-*' --exclude-dir='ledger' "$KOL_PAT" "$REPO_ROOT/claude-hooks" "$REPO_ROOT/bootstrap" "$REPO_ROOT/launch" "$REPO_ROOT/adapters" "$REPO_ROOT/autopilots" "$REPO_ROOT/docs" 2>/dev/null | wc -l)
[ "$HITS2" -eq 0 ] && ok "no KOL identifier residue" || bad "$HITS2 KOL identifier hits"
HITS3=$(grep -rn --exclude=doctor.sh --exclude=dev-forge-migration-plan.md --exclude-dir='hooks-old-*' --exclude-dir='ledger' 'GodotProjects/king-of-likes' "$REPO_ROOT/claude-hooks" "$REPO_ROOT/bootstrap" "$REPO_ROOT/launch" "$REPO_ROOT/adapters" "$REPO_ROOT/autopilots" "$REPO_ROOT/docs" 2>/dev/null | grep -v ':\s*#' | wc -l)
[ "$HITS3" -eq 0 ] && ok "no KOL checkout path literals" || bad "$HITS3 KOL path literal hits (code lines)"

# ⑤ settings registration consistency (only meaningful post-cutover)
echo "--- 5. settings registration (post-cutover check)"
if [ -f "$SETTINGS" ] && grep -q "$ENGINE_DIR/hook-wrapper.sh" "$SETTINGS" 2>/dev/null; then
  if node "$SELF_DIR/registry-patch.js" verify --settings "$SETTINGS" \
    --manifest "$SELF_DIR/hooks-registration.json" --global-hooks "$ENGINE_DIR" >/dev/null 2>&1; then
    ok "settings registered → this checkout"
  else bad "settings registered but inconsistent with manifest"; fi
else
  echo "  [SKIP] settings not yet pointed at this checkout (pre-cutover state is valid)"
fi

echo "=== doctor: $PASS PASS / $FAIL FAIL ==="
[ "$FAIL" -eq 0 ]
