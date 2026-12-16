#!/bin/bash
# test_grepai_reminder_skill_ref_see1749.sh
# QA Test Suite for SEE-1749 §SPEC-008: grepai-search-reminder message wording.
# Validates (all behavior-level, against real engine + real rules-v2.json):
#   S1 trigger preserved: grep/rg/ag/ack commands and native Grep tool still
#      emit the grepai-search-reminder context message;
#   S2 wording updated: message directs to the /grepai skill (semantic search
#      via Hybrid Search) and no longer instructs direct grepai-MCP toolset use;
#   S3 non-triggers stay silent (ls / Read tool / TaskStop-irrelevant payloads);
#   S4 rule stays non-blocking (never deny).
# Related Issue: SEE-1749 (§SPEC-007 baseline: active rule rules-v2.json:471
#   was the only non-archive message hit; docs/archive copies out of scope).
# Test Type: Unit + Integration + Regression
#
# v1↔v2↔SEE-1749 note: SEE-1238 (v2) 文案为「优先使用 grepai MCP 工具集」；
#   SEE-1749 起改为「必须使用 /grepai 技能进行语义搜索（默认 Hybrid Search）」，
#   与平台 grepai 技能正文及六名 agent 指令的统一口径一致。本套件钉住新口径。

set -uo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

PASS=0
FAIL=0
WARN=0
RESULTS=()

pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS + 1)); RESULTS+=("PASS|$1"); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL + 1)); RESULTS+=("FAIL|$1"); }
warn() { echo -e "  ${YELLOW}[WARN]${NC} $1"; WARN=$((WARN + 1)); RESULTS+=("WARN|$1"); }

separator() { echo ""; echo -e "${CYAN}--- $1 ---${NC}"; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RULES="$PROJECT_ROOT/../dev-forge-assets/hooks/rules-v2.json"
HOOK="$PROJECT_ROOT/packages/engine/unified/unified-hook.sh"
TMP_OUT=$(mktemp)
TMP_LOG=$(mktemp)
# Unique per-run scope id: sentinels/state are keyed by scope; a fixed id would
# make the suite non-idempotent and leak into other sessions' hook state.
TASK_TAG="see1749-$$"
RUN_N=0

echo "============================================"
echo "  SEE-1749 grepai-search-reminder skill-ref suite"
echo "  Date: $(date -Iseconds)"
echo "============================================"

cleanup() {
    rm -f "$TMP_OUT" "$TMP_LOG" 2>/dev/null
}
trap cleanup EXIT

# run_hook <command_json_value> -> writes hook stdout to $TMP_OUT
# PostToolUse + Bash payloads only: keeps rules.d engagement deterministic
# (grepai-search-reminder is the only enabled PostToolUse rule matching these).
run_hook() {
    RUN_N=$((RUN_N + 1))
    local scope="${TASK_TAG}-${RUN_N}"
    local payload
    payload=$(printf '{"tool_name":"Bash","tool_input":{"command":%s}}' "$1" \
        | python3 -c "
import json, sys
d = json.load(sys.stdin)
d['hook_event_name'] = 'PostToolUse'
print(json.dumps(d))")
    printf '%s' "$payload" \
        | MULTICA_AGENT_NAME="Bachi" MULTICA_TASK_ID="$scope" \
          PWD="$PROJECT_ROOT" PROJECT_ROOT="$PROJECT_ROOT" \
          HOOK_SCOPE_ID="$scope" \
          UNIFIED_RULES_FILE="$RULES" HOOK_FIRE_LOG="$TMP_LOG" \
          bash "$HOOK" > "$TMP_OUT" 2>/dev/null
}

# run_tool <json_payload> -> writes hook stdout to $TMP_OUT
run_tool() {
    RUN_N=$((RUN_N + 1))
    local scope="${TASK_TAG}-${RUN_N}"
    printf '%s' "$1" \
        | python3 -c "
import json, sys
d = json.load(sys.stdin)
d['hook_event_name'] = 'PostToolUse'
print(json.dumps(d))" \
        | MULTICA_AGENT_NAME="Bachi" MULTICA_TASK_ID="$scope" \
          PWD="$PROJECT_ROOT" PROJECT_ROOT="$PROJECT_ROOT" \
          HOOK_SCOPE_ID="$scope" \
          UNIFIED_RULES_FILE="$RULES" HOOK_FIRE_LOG="$TMP_LOG" \
          bash "$HOOK" > "$TMP_OUT" 2>/dev/null
}

# reminder_ctx -> prints additionalContext if the reminder fired, else empty
reminder_ctx() {
    python3 -c "
import json
try:
    d = json.load(open('$TMP_OUT'))
    ctx = d.get('hookSpecificOutput', {}).get('additionalContext', '') or ''
    print(ctx if 'grepai-search-reminder' in ctx else '')
except Exception as e:
    print('PARSE_ERROR:' + str(e))
"
}

# is_denied -> YES if hook denied the tool call (must never happen: non-blocking)
is_denied() {
    python3 -c "
import json
try:
    d = json.load(open('$TMP_OUT'))
    print('YES' if d.get('hookSpecificOutput', {}).get('permissionDecision') == 'deny' else 'NO')
except Exception:
    print('PARSE_ERROR')
"
}

# assert_remind_msg <label> <python-expr on ctx> — reminder fired AND expr true
# expr receives ctx as string variable `ctx`; must print OK or a MISSING:... diag
assert_remind_msg() {
    local label="$1" expr="$2" result
    result=$(reminder_ctx | python3 -c "
import sys
ctx = sys.stdin.read()
$expr
")
    if [ "$result" = "OK" ]; then
        pass "$label"
    else
        fail "$label ($result)"
    fi
}

assert_no_remind() {
    local label="$1"
    if [ -z "$(reminder_ctx)" ]; then
        pass "$label"
    else
        fail "$label (unexpected grepai-search-reminder in output)"
    fi
}

assert_never_denied() {
    local label="$1"
    if [ "$(is_denied)" = "NO" ]; then
        pass "$label"
    else
        fail "$label (hook denied — rule must be non-blocking)"
    fi
}

# ============================================================
separator "Suite S1: New wording — directs to /grepai skill, not direct MCP toolset"
# ============================================================

echo ""
echo "[S1.1] grep command reminder references the /grepai skill"
run_hook '"grep -rn foo ."'
assert_remind_msg "S1.1 message contains /grepai skill directive and semantic-search intent" "
need = ['grepai-search-reminder', '/grepai 技能', '语义搜索']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"

echo ""
echo "[S1.2] old direct-tool instruction is gone"
assert_remind_msg "S1.2 message no longer instructs direct grepai MCP toolset use" "
old = ['MCP 工具集', 'mcp__grepai__grepai_search']
present = [s for s in old if s in ctx]
print('OK' if not present else 'STALE:' + str(present))"

echo ""
echo "[S1.3] message keeps Hybrid Search default requirement (platform skill alignment)"
assert_remind_msg "S1.3 message mentions Hybrid Search" "
print('OK' if 'Hybrid Search' in ctx else 'MISSING:Hybrid Search')"

# ============================================================
separator "Suite S2: Trigger behavior preserved (command dimension)"
# ============================================================

echo ""
echo "[S2.1] grep-family commands still trigger with new wording"
for cmd in 'grep -rn foo .' 'rg pattern src/' 'ag func .' 'ack --type gd hp_bar'; do
    run_hook "\"$cmd\""
    assert_remind_msg "S2.1 '$cmd' still reminds with /grepai skill directive" "
need = ['/grepai 技能']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"
done
assert_never_denied "S2.2 command triggers never deny (non-blocking preserved)"

# ============================================================
separator "Suite S3: Trigger behavior preserved (native Grep tool dimension)"
# ============================================================

echo ""
echo "[S3.1] native Grep tool payload still triggers"
run_tool '{"tool_name":"Grep","tool_input":{"pattern":"foo","path":"src"}}'
assert_remind_msg "S3.1 native Grep payload still reminds with /grepai skill directive" "
need = ['/grepai 技能', '语义搜索']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"
assert_never_denied "S3.2 native Grep trigger never denies (non-blocking preserved)"

# ============================================================
separator "Suite S4: Non-triggers stay silent"
# ============================================================

echo ""
echo "[S4.1] non-search commands and tools do not trigger"
run_hook '"ls -la"'
assert_no_remind "S4.1a ls does not trigger"
run_hook '"cat grep.txt"'
assert_no_remind "S4.1b cat grep.txt does not trigger"
run_hook '"git grep TODO"'
assert_no_remind "S4.1c git grep does not trigger (base=git)"
run_tool '{"tool_name":"Read","tool_input":{"file_path":"src/a.gd"}}'
assert_no_remind "S4.1d Read tool does not trigger"

echo ""
echo "[S5] Summary"
echo ""
echo -e "${CYAN}Results:${NC}"
echo -e "  ${GREEN}Passed:${NC}  $PASS"
echo -e "  ${RED}Failed:${NC}  $FAIL"
echo -e "  ${YELLOW}Warnings:${NC} $WARN"
echo ""
TOTAL=$((PASS + FAIL + WARN))
echo -e "  Total:   $TOTAL"

if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}OVERALL: PASS${NC}"
    exit 0
else
    echo -e "${RED}OVERALL: FAIL${NC}"
    exit 1
fi
