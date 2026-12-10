#!/bin/bash
# test_see1725_push_guard.sh
# SEE-1725 §SPEC-101: push-guard 不再拦截「当前分支未含最新默认分支」的推送
# （Check 3 祖先门删除）；force、master 直推、Check 5、SC4 行为不变；
# 恢复提示不再强制 rebase（merge-commit 收尾模型）。
#
# 判据（issue §SPEC-101）：
#   S1  落后 base 可推       —— 分支不含最新默认分支：显式 refspec / 裸 push 均放行
#   S2  落后 base 共享分支可推 —— 跟踪 origin/<wb> 的分支在 wb 落后默认分支时仍放行
#   S3  直推仍拦（Check 4）   —— master 分支裸 push → exit 2
#   S4  错目标仍拦（Check 5） —— metadata 设 working_branch 后推其他分支 → exit 2
#   S5  远端抢先仍拦（SC4）   —— origin/<wb> 被抢先 → exit 2，恢复提示为 merge 且无 rebase
#   G1-G5 gates 层           —— master/main 直推 deny、force deny（恢复文案无 rebase）、
#                              普通分支推送 allow（落后与否不影响 gates 判定）
#
# 自包含：本地 bare origin + 临时 clone + multica/PATH shim；不触网、不写生产状态。
# Test Type: Behavior

set -uo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; NC='\033[0m'
PASS=0; FAIL=0
pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL+1)); }
section() { echo ""; echo -e "${CYAN}--- $1 ---${NC}"; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK_SCRIPT="$ROOT/claude-hooks/scripts/push-guard.sh"
ENGINE="$ROOT/claude-hooks/unified/engine.js"
GATES="$ROOT/claude-hooks/unified/rules.d/push-guard-gates.json"

# 会话环境隔离：期望建立在无 multica 会话泄漏的确定性基线上（同 see1516 惯例）
unset MULTICA_TASK_ID MULTICA_AGENT_ID MULTICA_AGENT_NAME \
      MULTICA_TOKEN MULTICA_SERVER_URL MULTICA_WORKSPACE_ID \
      PROJECT_ROOT TARGET_REPO_ROOT GQT_REPO_ROOT

FIX="$(mktemp -d /tmp/see1725pg.XXXXXX)"
SANDBOX_TEMP="$FIX/tmp"
mkdir -p "$SANDBOX_TEMP"
export TEMP="$SANDBOX_TEMP"
trap 'rm -rf "$FIX"' EXIT

WB="shared/SEE-1725T"
FAKE_ISSUE="00000000-0000-4000-8000-00000000seet"

json_esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

# multica shim：按需提供 working_branch 元数据（写到 $FIX/meta_branch 决定是否启用）
make_multica_shim() {
  local dir="$1"
  mkdir -p "$dir"
  cat > "$dir/multica" <<EOF
#!/bin/bash
if [ "\$1" = "issue" ] && [ "\$2" = "run-messages" ]; then
  printf '%s\\n' '[{"issue_id":"$FAKE_ISSUE"}]'
  exit 0
fi
if [ "\$1" = "issue" ] && [ "\$2" = "metadata" ] && [ "\$3" = "list" ]; then
  if [ -s "$FIX/meta_branch" ]; then
    printf '%s\\n' "{\"working_branch\":\"\$(cat "$FIX/meta_branch")\"}"
  else
    printf '%s\\n' '{}'
  fi
  exit 0
fi
exit 0
EOF
  chmod +x "$dir/multica"
}

SHIM_BIN="$FIX/shim"
make_multica_shim "$SHIM_BIN"

# build_repo <name>：bare origin（master m1→m2）+ clone（分支见下）
# 返回 clone 路径。master m2 为默认分支最新提交；落后分支在 m1 上。
build_repo() {
  local name="$1"
  local origin="$FIX/$name-origin.git"
  local work="$FIX/$name"
  git init -q --bare -b master "$origin"
  git clone -q "$origin" "$work"
  git -C "$work" config user.email qa@see1725.test
  git -C "$work" config user.name SEE1725
  (
    cd "$work"
    echo m1 > f.txt && git add f.txt && git commit -qm m1
    git push -q origin master
    echo m2 >> f.txt && git add f.txt && git commit -qm m2
    git push -q origin master
  )
  echo "$work"
}

# run_guard <workdir> <command> [with-wb: yes|no]
# 输出 "rc\nstdout"；stderr 落 $FIX/last_stderr 供断言。
run_guard() {
  local workdir="$1" cmd="$2" with_wb="${3:-no}"
  local input out rc
  input=$(printf '{"tool_input":{"command":"%s"}}' "$(json_esc "$cmd")")
  : > "$FIX/last_stderr"
  if [ "$with_wb" = "yes" ]; then
    printf '%s' "$WB" > "$FIX/meta_branch"
    export MULTICA_TASK_ID="task-see1725"
  else
    : > "$FIX/meta_branch"
    unset MULTICA_TASK_ID
  fi
  out=$( cd "$workdir" && printf '%s' "$input" | \
    PROJECT_ROOT="$workdir" PATH="$SHIM_BIN:$PATH" bash "$HOOK_SCRIPT" 2>"$FIX/last_stderr" )
  rc=$?
  printf '%s\n%s' "$rc" "$out"
}

# expect_rc <label> <workdir> <cmd> <want-rc> [with-wb] [expect-passthrough]
expect_rc() {
  local label="$1" workdir="$2" cmd="$3" want="$4" with_wb="${5:-no}" pt="${6:-}"
  local res rc out input
  res=$(run_guard "$workdir" "$cmd" "$with_wb")
  rc=$(printf '%s' "$res" | head -1)
  out=$(printf '%s' "$res" | tail -n +2)
  input=$(printf '{"tool_input":{"command":"%s"}}\n' "$(json_esc "$cmd")")
  if [ "$rc" -ne "$want" ]; then
    fail "$label — exit: got $rc, expected $want（stderr: $(head -c 120 "$FIX/last_stderr")）"
    return
  fi
  if [ -n "$pt" ] && [ "$out" != "$input" ]; then
    fail "$label — exit ok but stdout 不是 passthrough"
    return
  fi
  pass "$label"
}

# --- 脚本层 fixture ---
WORK_S1=$(build_repo work-s1)
(
  cd "$WORK_S1"
  # 落后 base 的普通分支：跟踪 origin/feature/stale，不含 master m2
  git checkout -qb feature/stale master~1
  git push -q -u origin feature/stale
)
WORK_S2=$(build_repo work-s2)
(
  cd "$WORK_S2"
  # 共享分支落后默认分支（wb 在 m1，master 已到 m2）
  git checkout -qb "$WB" master~1
  git push -q origin "$WB"
  git checkout -qb agent/see1725 "$WB"
  git branch -u "origin/$WB" agent/see1725 >/dev/null 2>&1
)
WORK_S3=$(build_repo work-s3)
( cd "$WORK_S3" && git branch -u origin/master master >/dev/null 2>&1 )
WORK_S4="$WORK_S2"  # 复用带 wb 元数据的仓库
WORK_S5=$(build_repo work-s5)
(
  cd "$WORK_S5"
  git checkout -qb "$WB" master~1
  git push -q origin "$WB"
  git checkout -qb agent/see1725 "$WB"
  git branch -u "origin/$WB" agent/see1725 >/dev/null 2>&1
  # 远端共享分支被另一 agent 抢先推进
  git checkout -q "$WB"
  echo racer > racer.txt && git add racer.txt && git commit -qm "racer advance"
  git push -q origin "$WB"
  git checkout -q agent/see1725
)

# --- gates 层 fixture（注册 kol 仓，同 see1516 惯例） ---
FIX_KOL="$FIX/kol"
git init -q -b master "$FIX_KOL"
git -C "$FIX_KOL" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX_KOL" remote add origin "https://github.com/tadki/KingOfLikes-Godot.git"
REG="$FIX/registry.json"
printf '%s' '{"version":1,"repos":[{"id":"kol","git":["https://github.com/tadki/KingOfLikes-Godot.git"]}]}' > "$REG"
STATE_DIR="$FIX/state"

gate() {
  ( cd "$FIX_KOL" && \
    printf '{"tool_name":"Bash","hook_event_name":"PreToolUse","tool_input":{"command":"%s"}}' "$(json_esc "$1")" | \
    env UNIFIED_RULES_FILE="$GATES" HOOK_REPO_REGISTRY="$REG" HOOK_STATE_DIR="$STATE_DIR" \
        HOOK_FIRE_LOG="$FIX/fire.log" HOOK_SCOPE_ID="see1725-suite" \
        node "$ENGINE" 2>/dev/null )
}

gate_expect_deny() { # <label> <cmd> <substr>
  local out; out=$(gate "$2")
  if printf '%s' "$out" | grep -q "permissionDecision.:.deny" && printf '%s' "$out" | grep -qF "$3"; then
    pass "$1"
  else
    fail "$1 — got: $(printf '%s' "$out" | head -c 160)"
  fi
}
gate_expect_allow() { # <label> <cmd>
  local out; out=$(gate "$2")
  if [ -z "$out" ]; then
    pass "$1"
  else
    fail "$1 — 意外命中: $(printf '%s' "$out" | head -c 160)"
  fi
}

echo "============================================"
echo "  SEE-1725 §SPEC-101 push-guard behavior"
echo "============================================"

section "S1 落后 base 可推（Check 3 删除）"
expect_rc "S1a 显式 refspec：落后 master 的普通分支推送放行" "$WORK_S1" "git push origin feature/stale" 0 no pt
expect_rc "S1b 裸 push：落后 master 的普通分支推送放行"      "$WORK_S1" "git push"                  0 no pt
if grep -q "未包含最新的" "$FIX/last_stderr" 2>/dev/null; then
  fail "S1c stderr 残留 Check 3 文案（未包含最新的）"
else
  pass "S1c stderr 无 Check 3 祖先门文案"
fi

section "S2 落后 base 的共享分支可推（回归钉：working-branch 语义不变）"
expect_rc "S2 裸 push：跟踪 origin/<wb> 且 wb 落后 master → 放行" "$WORK_S2" "git push" 0 yes pt

section "S3 直推仍拦（Check 4 回归钉）"
expect_rc "S3 master 分支裸 push → Check 4 拦" "$WORK_S3" "git push" 2 no

section "S4 错目标仍拦（Check 5 回归钉）"
expect_rc "S4 metadata 设 wb 后推其他分支 → 拦" "$WORK_S4" "git push origin HEAD:refs/heads/not-the-wb" 2 yes

section "S5 远端抢先仍拦（SC4，恢复提示 merge 化）"
expect_rc "S5 origin/<wb> 被抢先 → SC4 拦" "$WORK_S5" "git push origin HEAD:refs/heads/$WB" 2 yes
if grep -q "rebase" "$FIX/last_stderr"; then
  fail "S5a SC4 恢复提示仍强制 rebase"
else
  pass "S5a SC4 恢复提示无 rebase"
fi
if grep -q "merge origin/$WB" "$FIX/last_stderr"; then
  pass "S5b SC4 恢复提示给出 merge origin/<wb>"
else
  fail "S5b SC4 恢复提示缺少 merge origin/<wb>（stderr: $(head -c 200 "$FIX/last_stderr")）"
fi

section "G gates 层：force / master 直推门禁不变；恢复文案去 rebase"
gate_expect_allow "G4 普通分支推送 allow（落后与否不影响 gates）" "git push origin feature/x"
gate_expect_deny  "G1 直推 master → master 门"                  "git push origin master"                  "禁止直接 push"
gate_expect_deny  "G2 直推 main → master 门"                    "git push origin main"                    "禁止直接 push"
gate_expect_deny  "G5 --force-with-lease → force 门"            "git push --force-with-lease origin feature/x" "禁止 force-push"
FORCE_OUT=$(gate "git push --force origin feature/x")
if printf '%s' "$FORCE_OUT" | grep -q "permissionDecision.:.deny" && printf '%s' "$FORCE_OUT" | grep -qF "禁止 force-push"; then
  pass "G3 --force → force 门 deny"
else
  fail "G3 --force 未被 force 门 deny：$(printf '%s' "$FORCE_OUT" | head -c 160)"
fi
if printf '%s' "$FORCE_OUT" | grep -q "rebase"; then
  fail "G3a force 门恢复文案仍含 rebase"
else
  pass "G3a force 门恢复文案无 rebase"
fi
if printf '%s' "$FORCE_OUT" | grep -q "普通推送"; then
  pass "G3b force 门恢复文案指向普通推送"
else
  fail "G3b force 门恢复文案缺少普通推送指引"
fi

echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "SEE-1725 §SPEC-101 suite: ALL PASS ($PASS)"
  exit 0
fi
echo "SEE-1725 §SPEC-101 suite: FAIL ($FAIL of $((PASS+FAIL)))"
exit 1
