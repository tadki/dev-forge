#!/bin/bash
# test_one_shot_window_see1829.sh
# SEE-1829 §SPEC-018: one_shot windowed rules must judge normally in the CURRENT
# production runtime environment.
#
# Production hook process env (evidence 2026-12-31, this machine):
#   - MULTICA_AGENT_NAME: set (agent identity)
#   - MULTICA_TASK_ENV_FILE: set -> daemon-written JSON {"active":true,"env":
#     {"MULTICA_TASK_ID":"<run-uuid>", ...}}; the task id is NO LONGER a process
#     env var
#   - MULTICA_TASK_ID / MULTICA_ISSUE_ID / HOOK_ISSUE_ID / HOOK_SCOPE_ID: absent
# The entry resolves HOOK_ISSUE_ID by grepping $MULTICA_DAEMON_LOG (override
# supported by unified-hook.sh) for "picked task ... task=<TASK_ID> issue=<ID>".
#
# This suite mirrors that env exactly (absent vars removed via env -u; fixture
# env file in the production JSON shape; fixture daemon log via the entry's
# MULTICA_DAEMON_LOG override) and runs the WORKING TREE's real engine entry
# against the REAL deployed rules file (dev-forge-assets deployment), which
# carries the real windowed rules (*/-reminder, */-skill-check, hindsight).
# env:devforge-deployed-rules (needs the deployed rules file; no deployment on
# CI runners — registered in run_all.sh EXCLUDED with this attribution).
#
# Assertions:
#   S1 windowed reminder: same agent+issue fires once, then silent, new issue fires again
#   S2 skill-check: Refacty comment add blocked without skill, allowed with skill
#      (multica shim supplies the run-messages transcript; production PATH has multica)
#   S3 other agents see no refacty-tidy output
#   S4 calls without issue context are NOT blocked; fire log warning text matches
#      the actual skip behavior

set -uo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
NC='\033[0m'

PASS=0
FAIL=0

pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS + 1)); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL + 1)); }
separator() { echo ""; echo -e "${CYAN}--- $1 ---${NC}"; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
ENTRY="$REPO_ROOT/packages/engine/unified/unified-hook.sh"
RULES="${SEE1829_RULES:-$HOME/tools/dev-forge/assets/hooks/rules-v2.json}"

[ -f "$ENTRY" ] || { echo "FATAL: engine entry missing: $ENTRY"; exit 1; }
[ -r "$RULES" ] || { echo "FATAL: real rules file not readable: $RULES (deployed dev-forge-assets checkout required)"; exit 1; }

FIXTURE="$(mktemp -d /tmp/see1829w.XXXXXX)"
STATE="$FIXTURE/state"
FIRELOG="$FIXTURE/hook-fire.log"
DAEMON_LOG="$FIXTURE/daemon.log"
ENVFILE="$FIXTURE/task-env.json"
STDIN_FILE="$FIXTURE/stdin.json"
SHIM_DIR="$FIXTURE/bin"
mkdir -p "$SHIM_DIR" "$STATE"

# multica shim: the engine's used_skill op runs
# `multica issue run-messages <uuid> --output json`; shim returns $MOCK_TRANSCRIPT
# content when set, else [] (transcript available, no skills recorded).
cat > "$SHIM_DIR/multica" <<'SHIMEOF'
#!/bin/bash
if [ -n "$MOCK_TRANSCRIPT" ] && [ -f "$MOCK_TRANSCRIPT" ]; then
    cat "$MOCK_TRANSCRIPT"
else
    echo "[]"
fi
SHIMEOF
chmod +x "$SHIM_DIR/multica"

TRANSCRIPT_EMPTY="$(mktemp /tmp/see1829w-empty.XXXXXX)"
printf '%s' '[]' > "$TRANSCRIPT_EMPTY"
TRANSCRIPT_REFACTY="$(mktemp /tmp/see1829w-refacty.XXXXXX)"
printf '%s' '[{"type":"tool_use","tool":"Skill","input":{"skill":"refacty-tidy"}}]' > "$TRANSCRIPT_REFACTY"

# one_shot sentinel cache / issue-id cache are keyed by task id under /tmp;
# fresh UUIDs per run keep them collision-free and trackable for cleanup.
TASK_IDS=()
new_task_id() {
    local id
    id="$(uuidgen 2>/dev/null || python3 -c 'import uuid;print(uuid.uuid4())')"
    id="$(printf '%s' "$id" | tr 'A-F' 'a-f')"
    TASK_IDS+=("$id")
    printf '%s' "$id"
}

clean_sentinels() {
    rm -f "$STATE"/.hook-fired-* 2>/dev/null
}

# write_envfile <task_uuid> — daemon env file, production JSON shape.
# MULTICA_TOKEN deliberately omitted: the fix must not need it and fixtures
# must not carry credentials.
write_envfile() {
    printf '{"active":true,"env":{"MULTICA_TASK_CONFIG_ROOT":"/nonexistent","MULTICA_TASK_ID":"%s","MULTICA_TASK_SLOT":"1"}}' "$1" > "$ENVFILE"
}

# run_hook <payload> <agent> <task_uuid|NONE> <issue_uuid> <transcript> <envfile:yes|no> [keep-window]
# Mirrors the production hook process env: no MULTICA_TASK_ID / MULTICA_ISSUE_ID /
# HOOK_ISSUE_ID / HOOK_SCOPE_ID process vars; only the runtime-provided vars.
# keep-window: skip sentinel cleanup (same agent×issue window as previous run,
# for one_shot suppression assertions; P0 suite's run_entry_keep variant).
run_hook() {
    local payload="$1" agent="$2" task_id="$3" issue_id="$4" transcript="$5" with_envfile="$6" keep="${7:-}"
    [ "$keep" = "keep-window" ] || clean_sentinels
    : > "$FIRELOG"
    printf '{"tool_name":"Bash","tool_input":{"command":%s},"hook_event_name":"PreToolUse"}' "$payload" > "$STDIN_FILE"
    {
        printf '12:00:00.000 INF worker started component=daemon\n'
        printf '14:00:00.000 INF picked task component=daemon task=%s issue=%s agent=%s provider=claude\n' "$task_id" "$issue_id" "$agent"
        # transcript 回显污染行（真实 daemon.log 实测形态）：agent 消息正文引用
        # "picked task" 且同样带 task=<id>，排在 INF 行之后——反查必须靠行首锚定
        # INF 格式取到 INF 行，而不是被这行 tail -1 截走（SEE-1829 阶段⑥ 第二层根因）。
        printf '14:00:01.000 DBG agent component=daemon task=%s text="daemon.log 里 picked task task=<uuid>"\n' "$task_id"
    } > "$DAEMON_LOG"
    write_envfile "$task_id"
    local -a E
    E=(env -u MULTICA_TASK_ID -u MULTICA_ISSUE_ID -u HOOK_ISSUE_ID -u HOOK_SCOPE_ID -u HOOK_RUN_SCOPE_ID
        -u MULTICA_TASK_ENV_FILE
        MULTICA_AGENT_NAME="$agent"
        MULTICA_DAEMON_LOG="$DAEMON_LOG"
        MOCK_TRANSCRIPT="$transcript"
        PATH="$SHIM_DIR:$PATH")
    [ "$with_envfile" = "yes" ] && E+=("MULTICA_TASK_ENV_FILE=$ENVFILE")
    "${E[@]}" \
        UNIFIED_RULES_FILE="$RULES" \
        HOOK_FIRE_LOG="$FIRELOG" \
        HOOK_STATE_DIR="$STATE" \
        PROJECT_ROOT="$REPO_ROOT" \
        bash "$ENTRY" < "$STDIN_FILE" > "$FIXTURE/out.json" 2>/dev/null
    HOOK_EXIT=$?
    HOOK_STDOUT="$(cat "$FIXTURE/out.json")"
}

ctx() {
    python3 -c "
import json
try:
    d = json.load(open('$FIXTURE/out.json'))
    print(d.get('hookSpecificOutput', {}).get('additionalContext', '') or '')
except Exception:
    print('')
"
}

is_denied() {
    python3 -c "
import json
try:
    d = json.load(open('$FIXTURE/out.json'))
    print('YES' if d.get('hookSpecificOutput', {}).get('permissionDecision') == 'deny' else 'NO')
except Exception:
    print('NO')
"
}

deny_reason() {
    python3 -c "
import json
try:
    d = json.load(open('$FIXTURE/out.json'))
    print(d.get('hookSpecificOutput', {}).get('permissionDecisionReason', '') or '')
except Exception:
    print('')
"
}

assert_remind_msg() {
    local label="$1" expr="$2" result
    result=$(ctx | python3 -c "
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
    if [ "$(ctx | /usr/bin/grep -c 'refacty-tidy-reminder')" = "0" ]; then
        pass "$label"
    else
        fail "$label (unexpected refacty-tidy-reminder in output)"
    fi
}

assert_not_denied() {
    local label="$1"
    if [ "$(is_denied)" = "NO" ]; then
        pass "$label"
    else
        fail "$label (unexpected deny)"
    fi
}

assert_denied() {
    local label="$1"
    if [ "$(is_denied)" = "YES" ]; then
        pass "$label"
    else
        fail "$label (expected deny, hook did not block)"
    fi
}

assert_reason_contains() {
    local label="$1" needle="$2"
    if deny_reason | /usr/bin/grep -qF -- "$needle"; then
        pass "$label"
    else
        fail "$label (deny reason missing: $needle)"
    fi
}

assert_fire_log() {
    local label="$1" pattern="$2"
    if /usr/bin/grep -qE -- "$pattern" "$FIRELOG"; then
        pass "$label"
    else
        fail "$label (fire log missing: $pattern)"
    fi
}

assert_output_free_of() {
    local label="$1" needle="$2"
    if /usr/bin/grep -qF -- "$needle" "$FIXTURE/out.json"; then
        fail "$label (output contains '$needle')"
    else
        pass "$label"
    fi
}

assert_exit_zero() {
    local label="$1"
    if [ "$HOOK_EXIT" = "0" ]; then
        pass "$label"
    else
        fail "$label (exit=$HOOK_EXIT)"
    fi
}

cleanup() {
    rm -rf "$FIXTURE" "$TRANSCRIPT_EMPTY" "$TRANSCRIPT_REFACTY" 2>/dev/null
    local id
    for id in "${TASK_IDS[@]:-}"; do
        [ -n "$id" ] && rm -f "/tmp/.hook-issue-id-$id" 2>/dev/null
    done
}
trap cleanup EXIT

echo "============================================"
echo "  SEE-1829 §SPEC-018 one_shot window suite"
echo "  Date: $(date -Iseconds)"
echo "============================================"

BENIGN='"ls -la"'
COMMENT_ADD='"multica issue comment add test-id --content-stdin"'

# ============================================================
separator "S1: windowed reminder — first fires, then silent, new issue fires again"
# ============================================================

TASK_A="$(new_task_id)"
ISSUE_A="$(new_task_id)"
run_hook "$BENIGN" "Refacty" "$TASK_A" "$ISSUE_A" "$TRANSCRIPT_EMPTY" yes
assert_remind_msg "S1.1 first Refacty call emits /refacty-tidy reminder (env-file task id resolved)" "
need = ['refacty-tidy-reminder', '/refacty-tidy']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"
assert_not_denied "S1.2 reminder path never denies"
assert_fire_log "S1.3 fire log records the reminder hit" 'fired=.*refacty-tidy-reminder.*action=context'
assert_exit_zero "S1.4 entry exits 0"

run_hook "$BENIGN" "Refacty" "$TASK_A" "$ISSUE_A" "$TRANSCRIPT_EMPTY" yes keep-window
assert_no_remind "S1.5 same agent+issue second call stays silent (one_shot window)"

TASK_B="$(new_task_id)"
ISSUE_B="$(new_task_id)"
run_hook "$BENIGN" "Refacty" "$TASK_B" "$ISSUE_B" "$TRANSCRIPT_EMPTY" yes
assert_remind_msg "S1.6 new issue (new run) fires the reminder again" "
need = ['refacty-tidy-reminder']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"

# ============================================================
separator "S2: skill-check — comment add blocked without skill, allowed with skill"
# ============================================================

TASK_C="$(new_task_id)"
ISSUE_C="$(new_task_id)"
run_hook "$COMMENT_ADD" "Refacty" "$TASK_C" "$ISSUE_C" "$TRANSCRIPT_EMPTY" yes
assert_denied "S2.1 comment add without refacty-tidy used is blocked"
assert_reason_contains "S2.2 deny text directs to /refacty-tidy self-check" "/refacty-tidy"
assert_fire_log "S2.3 fire log records the skill-check deny" 'fired=.*refacty-tidy-skill-check.*action=deny'

TASK_D="$(new_task_id)"
ISSUE_D="$(new_task_id)"
run_hook "$COMMENT_ADD" "Refacty" "$TASK_D" "$ISSUE_D" "$TRANSCRIPT_REFACTY" yes
assert_not_denied "S2.4 comment add with Skill(refacty-tidy) used passes"

# ============================================================
separator "S3: other agents see no refacty-tidy output"
# ============================================================

TASK_E="$(new_task_id)"
ISSUE_E="$(new_task_id)"
run_hook "$COMMENT_ADD" "Bachi" "$TASK_E" "$ISSUE_E" "$TRANSCRIPT_EMPTY" yes
assert_output_free_of "S3.1 Bachi comment add output free of refacty-tidy" "refacty-tidy"

# ============================================================
separator "S4: no issue context — not blocked, log text matches skip behavior"
# ============================================================

TASK_F="$(new_task_id)"
ISSUE_F="$(new_task_id)"
run_hook "$BENIGN" "Refacty" "$TASK_F" "$ISSUE_F" "$TRANSCRIPT_EMPTY" no
assert_exit_zero "S4.1 no-context call exits 0 (fail-open)"
assert_not_denied "S4.2 no-context call is not blocked"
assert_no_remind "S4.3 no-context call gets no windowed reminder"
assert_fire_log "S4.4 fire log warning names the missing var (text matches skip)" 'one-shot window env missing .* missing=HOOK_ISSUE_ID -> fail-open skip'

run_hook "$COMMENT_ADD" "Refacty" "$TASK_F" "$ISSUE_F" "$TRANSCRIPT_EMPTY" no
assert_not_denied "S4.5 no-context comment add is not blocked (windowed check skips)"

echo ""
echo "Results: PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}OVERALL: PASS${NC}"
    exit 0
else
    echo -e "${RED}OVERALL: FAIL${NC}"
    exit 1
fi
