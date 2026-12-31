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
# supported by unified-hook.sh) for the anchored INF picked-task line.
#
# Rules source: in-repo fixture written by this suite (see1829-fixture-reminder +
# see1829-fixture-skill-check, isomorphic copies of the refacty-tidy pair) — no
# deployment dependency, runs as a standing CI check. When the deployed real
# rules file is readable, S5 additionally smoke-runs the same scenario against it
# (skipped with a note otherwise; env tag env:devforge-deployed-rules for that
# optional section only).
#
# Assertions:
#   S1 windowed reminder: same agent+issue fires once, then silent, new issue fires again
#   S2 skill-check: Refacty comment add blocked without skill, allowed with skill
#      (multica shim supplies the run-messages transcript; production PATH has multica)
#   S3 other agents see no fixture output
#   S4 calls without issue context are NOT blocked; fire log warning text matches
#      the actual skip behavior (rule not executed this time)
#   S5 optional deployed-rules smoke (readable file only)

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

[ -f "$ENTRY" ] || { echo "FATAL: engine entry missing: $ENTRY"; exit 1; }

FIXTURE="$(mktemp -d /tmp/see1829w.XXXXXX)"
STATE="$FIXTURE/state"
FIRELOG="$FIXTURE/hook-fire.log"
DAEMON_LOG="$FIXTURE/daemon.log"
ENVFILE="$FIXTURE/task-env.json"
STDIN_FILE="$FIXTURE/stdin.json"
SHIM_DIR="$FIXTURE/bin"
FIXTURE_RULES="$FIXTURE/rules-v2.json"
mkdir -p "$SHIM_DIR" "$STATE"

# 夹具规则（仓内随本测试提交）：真实规则里 refacty-tidy 对的同构副本，
# 只换名称与文案；不含任何生产路径依赖，CI 可常设执行。
cat > "$FIXTURE_RULES" <<'FIXTURE_RULES_JSON'
{
  "version": 2,
  "rules": [
    {
      "name": "see1829-fixture-reminder",
      "on": {
        "in": [
          "PreToolUse"
        ]
      },
      "agents": {
        "include": [
          "Refacty"
        ]
      },
      "enabled": true,
      "action": [
        {
          "op": "context",
          "message": "[see1829-fixture-reminder] 你正在以 Refacty 身份运行。\n[see1829-fixture-reminder] 对于整理类任务，调用 /see1829-fixture 加载技能。"
        }
      ],
      "one_shot": {
        "ids": [
          "MULTICA_AGENT_NAME",
          "HOOK_ISSUE_ID"
        ]
      },
      "owner": "Atlas",
      "blocking": false
    },
    {
      "name": "see1829-fixture-skill-check",
      "on": {
        "in": [
          "PreToolUse"
        ]
      },
      "agents": {
        "include": [
          "Refacty"
        ]
      },
      "one_shot": {
        "ids": [
          "MULTICA_AGENT_NAME",
          "HOOK_ISSUE_ID"
        ]
      },
      "enabled": true,
      "when": {
        "op": "all",
        "args": [
          {
            "op": "command",
            "scope": "current",
            "pattern": "multica issue comment add(\\s|$)"
          },
          {
            "op": "not",
            "arg": {
              "op": "used_skill",
              "skill": "see1829-fixture"
            }
          }
        ]
      },
      "action": [
        {
          "op": "deny",
          "message": "**错误：发布 comment 已被拦截，必须进行自查** 。检测到本次 run 你未使用任何工作类技能，判定是否应使用：所有整理类任务 -> /see1829-fixture。如要继续发布 comment 请回复自查确认后再尝试。"
        }
      ],
      "owner": "Atlas",
      "blocking": true
    }
  ]
}
FIXTURE_RULES_JSON

# multica shim: the engine's used_skill op and the entry's rotated-log fallback
# both run `multica issue run-messages <uuid> --output json`. Precedence:
# MOCK_RUN_MESSAGES (entry fallback canned rows) > MOCK_TRANSCRIPT (canned
# transcript) > []. MOCK_CALLS appends each argv line for call-count assertions.
cat > "$SHIM_DIR/multica" <<'SHIMEOF'
#!/bin/bash
if [ -n "$MOCK_CALLS" ]; then printf '%s\n' "$*" >> "$MOCK_CALLS"; fi
if [ "$1" = "issue" ] && [ "$2" = "run-messages" ]; then
    if [ -n "$MOCK_RUN_MESSAGES" ] && [ -f "$MOCK_RUN_MESSAGES" ]; then
        cat "$MOCK_RUN_MESSAGES"
    elif [ -n "$MOCK_TRANSCRIPT" ] && [ -f "$MOCK_TRANSCRIPT" ]; then
        cat "$MOCK_TRANSCRIPT"
    else
        echo "[]"
    fi
    exit 0
fi
if [ -n "$MOCK_TRANSCRIPT" ] && [ -f "$MOCK_TRANSCRIPT" ]; then
    cat "$MOCK_TRANSCRIPT"
else
    echo "[]"
fi
SHIMEOF
chmod +x "$SHIM_DIR/multica"

TRANSCRIPT_EMPTY="$(mktemp /tmp/see1829w-empty.XXXXXX)"
printf '%s' '[]' > "$TRANSCRIPT_EMPTY"
TRANSCRIPT_SKILL="$(mktemp /tmp/see1829w-skill.XXXXXX)"
printf '%s' '[{"type":"tool_use","tool":"Skill","input":{"skill":"see1829-fixture"}}]' > "$TRANSCRIPT_SKILL"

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
# Rules source follows $RUN_RULES (S5 smoke switches it to the deployed file).
RUN_RULES="$FIXTURE_RULES"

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
        UNIFIED_RULES_FILE="$RUN_RULES" \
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
    if [ "$(ctx | /usr/bin/grep -c 'see1829-fixture-reminder')" = "0" ]; then
        pass "$label"
    else
        fail "$label (unexpected see1829-fixture-reminder in output)"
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
    rm -rf "$FIXTURE" "$TRANSCRIPT_EMPTY" "$TRANSCRIPT_SKILL" 2>/dev/null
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
assert_remind_msg "S1.1 first Refacty call emits the fixture reminder (env-file task id resolved)" "
need = ['see1829-fixture-reminder', '/see1829-fixture']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"
assert_not_denied "S1.2 reminder path never denies"
assert_fire_log "S1.3 fire log records the reminder hit" 'fired=.*see1829-fixture-reminder.*action=context'
assert_exit_zero "S1.4 entry exits 0"

run_hook "$BENIGN" "Refacty" "$TASK_A" "$ISSUE_A" "$TRANSCRIPT_EMPTY" yes keep-window
assert_no_remind "S1.5 same agent+issue second call stays silent (one_shot window)"

TASK_B="$(new_task_id)"
ISSUE_B="$(new_task_id)"
run_hook "$BENIGN" "Refacty" "$TASK_B" "$ISSUE_B" "$TRANSCRIPT_EMPTY" yes
assert_remind_msg "S1.6 new issue (new run) fires the reminder again" "
need = ['see1829-fixture-reminder']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"

# ============================================================
separator "S2: skill-check — comment add blocked without skill, allowed with skill"
# ============================================================

TASK_C="$(new_task_id)"
ISSUE_C="$(new_task_id)"
run_hook "$COMMENT_ADD" "Refacty" "$TASK_C" "$ISSUE_C" "$TRANSCRIPT_EMPTY" yes
assert_denied "S2.1 comment add without fixture skill used is blocked"
assert_reason_contains "S2.2 deny text directs to /see1829-fixture self-check" "/see1829-fixture"
assert_fire_log "S2.3 fire log records the skill-check deny" 'fired=.*see1829-fixture-skill-check.*action=deny'

TASK_D="$(new_task_id)"
ISSUE_D="$(new_task_id)"
run_hook "$COMMENT_ADD" "Refacty" "$TASK_D" "$ISSUE_D" "$TRANSCRIPT_SKILL" yes
assert_not_denied "S2.4 comment add with Skill(see1829-fixture) used passes"

# ============================================================
separator "S3: other agents see no fixture output"
# ============================================================

TASK_E="$(new_task_id)"
ISSUE_E="$(new_task_id)"
run_hook "$COMMENT_ADD" "Bachi" "$TASK_E" "$ISSUE_E" "$TRANSCRIPT_EMPTY" yes
assert_output_free_of "S3.1 Bachi comment add output free of fixture output" "see1829-fixture"

# ============================================================
separator "S4: no issue context — not blocked, log text matches skip behavior"
# ============================================================

TASK_F="$(new_task_id)"
ISSUE_F="$(new_task_id)"
run_hook "$BENIGN" "Refacty" "$TASK_F" "$ISSUE_F" "$TRANSCRIPT_EMPTY" no
assert_exit_zero "S4.1 no-context call exits 0 (fail-open)"
assert_not_denied "S4.2 no-context call is not blocked"
assert_no_remind "S4.3 no-context call gets no windowed reminder"
assert_fire_log "S4.4 warning names the missing var and states the skip truthfully" \
    'one-shot window env missing .* missing=HOOK_ISSUE_ID -> fail-open skip（窗口取不到：本条规则本次不执行'

run_hook "$COMMENT_ADD" "Refacty" "$TASK_F" "$ISSUE_F" "$TRANSCRIPT_EMPTY" no
assert_not_denied "S4.5 no-context comment add is not blocked (windowed check skips)"

# ============================================================
separator "S6: rotated daemon log (日志已轮转场景) — platform fallback resolves the issue id"
# ============================================================

# Rotation fixture: daemon.log keeps only an UNRELATED task's INF line — no
# INF picked task row for the current task exists, so the grep finds nothing
# and the entry must fall back to the platform read-only interface.
TASK_H="$(new_task_id)"
ISSUE_H="$(new_task_id)"

run_hook_rotated() {
    local payload="$1" agent="$2" task_id="$3" issue_id="$4" transcript="$5" keep="${6:-}"
    [ "$keep" = "keep-window" ] || clean_sentinels
    : > "$FIRELOG"
    printf '{"tool_name":"Bash","tool_input":{"command":%s},"hook_event_name":"PreToolUse"}' "$payload" > "$STDIN_FILE"
    # 轮转后残留：只有别的任务的 INF 行，没有本任务的
    {
        printf '12:00:00.000 INF worker started component=daemon\n'
        printf '13:00:00.000 INF picked task component=daemon task=00000000-0000-4000-8000-000000000000 issue=11111111-1111-4111-8111-111111111111 agent=Other provider=claude\n'
        printf '14:00:01.000 DBG agent component=daemon task=%s text="daemon.log 里 picked task task=<uuid>"\n' "$task_id"
    } > "$DAEMON_LOG"
    write_envfile "$task_id"
    # issue_id 为空 = 模拟平台无本任务记录（接口返回空数组）
    if [ -n "$issue_id" ]; then
        printf '[{"type":"agent","task_id":"%s","issue_id":"%s","seq":1,"created_at":"2026-12-30T00:00:00Z","content":"hi"}]' "$task_id" "$issue_id" > "$FIXTURE/run-messages.json"
    else
        printf '%s' '[]' > "$FIXTURE/run-messages.json"
    fi
    env -u MULTICA_TASK_ID -u MULTICA_ISSUE_ID -u HOOK_ISSUE_ID -u HOOK_SCOPE_ID -u HOOK_RUN_SCOPE_ID \
        MULTICA_AGENT_NAME="$agent" MULTICA_TASK_ENV_FILE="$ENVFILE" MULTICA_DAEMON_LOG="$DAEMON_LOG" \
        MOCK_CALLS="$FIXTURE/calls.log" \
        MOCK_RUN_MESSAGES="$FIXTURE/run-messages.json" MOCK_TRANSCRIPT="$transcript" \
        PATH="$SHIM_DIR:$PATH" \
        UNIFIED_RULES_FILE="$RUN_RULES" HOOK_FIRE_LOG="$FIRELOG" HOOK_STATE_DIR="$STATE" \
        PROJECT_ROOT="$REPO_ROOT" \
        bash "$ENTRY" < "$STDIN_FILE" > "$FIXTURE/out.json" 2>/dev/null
    HOOK_EXIT=$?
    HOOK_STDOUT="$(cat "$FIXTURE/out.json")"
}

echo ""
echo "[S6.1] rotated log + platform fallback returns this task's issue"
run_hook_rotated "$BENIGN" "Refacty" "$TASK_H" "$ISSUE_H" "$TRANSCRIPT_EMPTY"
assert_remind_msg "S6.1a fallback-resolved issue anchors the window: reminder fires" "
need = ['see1829-fixture-reminder']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"
assert_not_denied "S6.1b fallback path never denies"
if [ "$(cat "/tmp/.hook-issue-id-$TASK_H" 2>/dev/null)" = "$ISSUE_H" ]; then
    pass "S6.1c fallback result cached to the existing cache file"
else
    fail "S6.1c cache missing or wrong (cache=$(cat "/tmp/.hook-issue-id-$TASK_H" 2>/dev/null))"
fi

echo ""
echo "[S6.2] rotated log + platform has no usable record -> fail-open, no mis-block"
TASK_I="$(new_task_id)"
run_hook_rotated "$BENIGN" "Refacty" "$TASK_I" "" "$TRANSCRIPT_EMPTY"
assert_exit_zero "S6.2a no-record call exits 0"
assert_not_denied "S6.2b no-record call is not blocked"
assert_no_remind "S6.2c no-record call gets no windowed reminder"
assert_fire_log "S6.2d warning names the missing var and states the skip truthfully" \
    'one-shot window env missing .* missing=HOOK_ISSUE_ID -> fail-open skip（窗口取不到：本条规则本次不执行'

echo ""
echo "[S6.3] fallback queried once per run — cached result reused, no repeat platform call"
CALLS_BEFORE=$(wc -l < "$FIXTURE/calls.log" 2>/dev/null || echo 0)
# 缓存锚定断言走 skill-check（该 agent×issue 窗口的首次拦截仍可用；reminder 窗口
# 已被 S6.1 消费，不再触发）。comment-add 会令引擎 used_skill 也调一次 run-messages
# （argv 与入口兜底完全相同），故用总行数增量判定：缓存命中 → 只增 when-ops 的
# 1 行；缓存失效 → 入口兜底 + when-ops 共 2 行。
run_hook_rotated "$COMMENT_ADD" "Refacty" "$TASK_H" "$ISSUE_H" "$TRANSCRIPT_EMPTY" keep-window
CALLS_AFTER=$(wc -l < "$FIXTURE/calls.log" 2>/dev/null || echo 0)
assert_denied "S6.3a cached issue still anchors the window (skill-check blocks without skill)"
assert_fire_log "S6.3a2 fire log records the cached-window skill-check deny" 'fired=.*see1829-fixture-skill-check.*action=deny'
CALLS_DELTA=$((CALLS_AFTER - CALLS_BEFORE))
if [ "$CALLS_DELTA" -eq 1 ]; then
    pass "S6.3b platform fallback invoked exactly once for the run (cache reused; call delta=1)"
else
    fail "S6.3b call delta=$CALLS_DELTA (want 1: only the engine's used_skill call; entry must read the cache)"
fi
if [ -z "$(cat "/tmp/.hook-issue-id-$TASK_I" 2>/dev/null)" ]; then
    pass "S6.3c failed lookup leaves no cache entry"
else
    fail "S6.3c negative lookup must not write a cache file"
fi

# ============================================================
separator "S5: deployed real rules smoke (optional — runs only if the file is readable)"
# ============================================================

RULES_DEPLOYED="${SEE1829_RULES:-$HOME/tools/dev-forge/assets/hooks/rules-v2.json}"
if [ -r "$RULES_DEPLOYED" ]; then
    RUN_RULES="$RULES_DEPLOYED"
    TASK_G="$(new_task_id)"
    ISSUE_G="$(new_task_id)"
    run_hook "$BENIGN" "Refacty" "$TASK_G" "$ISSUE_G" "$TRANSCRIPT_EMPTY" yes
    assert_remind_msg "S5.1 deployed real rules: Refacty first call emits refacty-tidy reminder" "
need = ['refacty-tidy-reminder', '/refacty-tidy']
missing = [s for s in need if s not in ctx]
print('OK' if not missing else 'MISSING:' + str(missing))"
    RUN_RULES="$FIXTURE_RULES"
else
    echo "  SKIP S5 (deployed rules not readable: $RULES_DEPLOYED) — env:devforge-deployed-rules"
fi

echo ""
echo "Results: PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}OVERALL: PASS${NC}"
    exit 0
else
    echo -e "${RED}OVERALL: FAIL${NC}"
    exit 1
fi
