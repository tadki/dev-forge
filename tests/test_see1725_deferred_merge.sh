#!/bin/bash
# test_see1725_deferred_merge.sh
# SEE-1725 §SPEC-102: 开发中不跟 master（merge-commit 收尾模型）。
#   repo-checkout 不再自动 rebase／merge／force 共享分支（§B 停用），
#   未推送保护与工作区保护不变；收尾 reconcile 改为 merge + 普通推送、
#   冲突可恢复；auto-pr-on-stop 不再用 rebase 修复远端抢先。
#
# 判据（issue §SPEC-102）：
#   M0 负向对照                           —— git sentinel 真实记录 push/merge（零调用断言有效性的前提，M1）
#   A1 §B 停用·落后默认分支不被自动合并   —— wb 落后 master（非重叠）→ align 后 wb 不变、零 push
#   A2 §B 停用·冲突形态不自动处理         —— wb 与 master 冲突分叉 → 无 metadata 钉、无 conflict hint、wb 不变
#   A3 未推送保护不变                     —— 本地未推送 commit → 保护 hint，commit 保留
#   A4 工作区保护不变                     —— dirty + 无未推送 → reset 后 stash pop 还原
#   B1 reconcile 收尾 = merge + 普通推送  —— exit 0、wb 含 master、wb tip 双 parent、无 rebase/force
#   B2 reconcile 冲突可恢复               —— exit 1 → 人工解决 merge → --continue → exit 0（推送无 force）
#   B2b L1：人工仅 git add 未收尾         —— --continue 由脚本 git commit --no-edit 收尾 → exit 0
#   B3 reconcile 远端抢先可恢复           —— 普通推送被拒 exit 2 → 重跑 → exit 0
#   B4 H1：冲突解决后远端抢先             —— --continue 原地追赶 origin/<wb>，人工解冲突提交与 racer 均保留
#   B4b H1：追赶 merge 再冲突             —— exit 1 分支保留、人工解冲突提交可达，解后 --continue 完成
#   C1 auto-pr 远端抢先修复改 merge       —— push 失败后 merge 重试成功，wb tip 双 parent，零 rebase
#
# 自包含：本地 bare origin + 临时 clone + PATH shim（multica/gh/git sentinel）；
# 不触网、不写生产状态、不动真实 multica issue。
# Test Type: Behavior

set -uo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; NC='\033[0m'
PASS=0; FAIL=0
pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL+1)); }
section() { echo ""; echo -e "${CYAN}--- $1 ---${NC}"; }

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$ROOT/claude-hooks/scripts/repo-checkout.sh"
RECONCILE="$ROOT/scripts/reconcile-working-branch.sh"
AUTO_PR="$ROOT/claude-hooks/scripts/auto-pr-on-stop.sh"

for f in "$HOOK" "$RECONCILE" "$AUTO_PR"; do
  [ -f "$f" ] || { fail "被测脚本缺失: $f"; exit 1; }
done

# 会话环境隔离
unset MULTICA_TASK_ID MULTICA_AGENT_ID MULTICA_AGENT_NAME \
      MULTICA_TOKEN MULTICA_SERVER_URL MULTICA_WORKSPACE_ID \
      PROJECT_ROOT TARGET_REPO_ROOT GQT_REPO_ROOT

FIX="$(mktemp -d /tmp/see1725dm.XXXXXX)"
SANDBOX_TEMP="$FIX/tmp"
mkdir -p "$SANDBOX_TEMP"
export TEMP="$SANDBOX_TEMP"
trap 'rm -rf "$FIX"' EXIT

WB="shared/SEE-1725D"
FAKE_ISSUE="00000000-0000-4000-8000-00000000seed"
REAL_GIT="$(command -v git)"

# --- PATH shims ------------------------------------------------------------

# git sentinel：记录 push/rebase/merge 子命令调用（merge-base 不算 merge），其余透传
make_git_sentinel() {
  local dir="$1" log="$2"
  mkdir -p "$dir"
  cat > "$dir/git" <<EOF
#!/bin/bash
sub=""
skip=""
for a in "\$@"; do
  if [ -n "\$skip" ]; then skip=""; continue; fi
  case "\$a" in
    -C|-c|--git-dir|--work-tree|--namespace) skip=1; continue ;;
    -*) continue ;;
    *) sub="\$a"; break ;;
  esac
done
case "\$sub" in
  push|rebase|merge) printf '%s\\n' "\$sub \$*" >> "$log" ;;
esac
exec "$REAL_GIT" "\$@"
EOF
  chmod +x "$dir/git"
}

# multica shim：working_branch 元数据 + metadata set 审计（断言零钉）
make_multica_shim() {
  local dir="$1" branch="$2" meta_set_log="$3"
  mkdir -p "$dir"
  cat > "$dir/multica" <<EOF
#!/bin/bash
if [ "\$1" = "issue" ] && [ "\$2" = "run-messages" ]; then
  printf '%s\\n' '[{"issue_id":"$FAKE_ISSUE"}]'
  exit 0
fi
if [ "\$1" = "issue" ] && [ "\$2" = "metadata" ] && [ "\$3" = "list" ]; then
  printf '%s\\n' '{"working_branch":"$branch"}'
  exit 0
fi
if [ "\$1" = "issue" ] && [ "\$2" = "metadata" ] && [ "\$3" = "set" ]; then
  echo "\$*" >> "$meta_set_log"
  exit 0
fi
exit 0
EOF
  chmod +x "$dir/multica"
}

# --- align helper 提取（与 see948/see1525 同款边界） -------------------------
extract_helper_lib() {
  local out="$1"
  local end_line
  end_line=$(grep -n '^try_auto_create_shared_branch()' "$HOOK" | head -1 | cut -d: -f1)
  [ -n "$end_line" ] || { echo "FATAL: helper 边界未找到" >&2; exit 2; }
  sed -n "8,$((end_line - 1))p" "$HOOK" > "$out"
}

jq_context() {
  printf '%s' "$1" | jq -r '.hookSpecificOutput.additionalContext // empty' 2>/dev/null
}

# build_align_fixture <root> <mode: behind|conflict>
#   bare origin + seed：master m1→m2；wb 在 m1。mode=conflict 时 wb/m2 各自改
#   conflict.txt 同一行（分叉冲突形态）。
# 返回 work clone 路径（分支 agent/see1725 跟踪 origin/<wb>）。
build_align_fixture() {
  local root="$1" mode="$2"
  local origin="$root/origin.git" seed="$root/seed" work="$root/work"
  git init -q --bare -b master "$origin"
  git clone -q "$origin" "$seed"
  git -C "$seed" config user.email qa@see1725d.test
  git -C "$seed" config user.name SEE1725D
  (
    cd "$seed"
    echo base > base.txt && git add base.txt && git commit -qm m1
    git checkout -qb "$WB"
    git push -q origin "$WB"
    if [ "$mode" = "conflict" ]; then
      git checkout -q master
      echo "agent line" > conflict.txt && git add conflict.txt && git commit -qm "wb conflict"
      git push -q origin "$WB"
      git checkout -q master
    fi
    echo m2 > master-only.txt && git add master-only.txt && git commit -qm m2
    if [ "$mode" = "conflict" ]; then
      echo "master line" > conflict.txt && git add conflict.txt && git commit -qm "m2 conflict"
    fi
    git push -q origin master
  )
  rm -rf "$seed"
  git clone -q "$origin" "$work"
  (
    cd "$work"
    git config user.email qa@see1725d.test
    git config user.name SEE1725D
    git checkout -q -b agent/see1725 "origin/$WB"
    git branch -u "origin/$WB" agent/see1725 >/dev/null 2>&1
  )
  echo "$work"
}

# run_align <work> <success_msg> <shim_dir>
run_align() {
  # $3 = PATH 前缀（git sentinel 与 multica shim 都必须在位——M1：只放 multica
  # 会使「零 push/rebase/merge」断言因 sentinel 未生效而恒真）
  local work="$1" msg="$2" path_prefix="$3"
  (
    set +u
    export PATH="$path_prefix:$PATH"
    source "$FIX/helper_lib.sh"
    cd "$work"
    align_agent_branch_to_working_branch "$work" "$WB" "$msg"
  )
}

echo "============================================"
echo "  SEE-1725 §SPEC-102 deferred-merge model"
echo "============================================"

extract_helper_lib "$FIX/helper_lib.sh"
bash -n "$FIX/helper_lib.sh" || { fail "helper lib 提取后有语法错误"; exit 1; }

# =========================== A 组：repo-checkout §B 停用 ===========================

section "M0 负向对照：git sentinel 确实记录 push/rebase/merge 调用"
NEG_SHIM="$FIX/m0-shim"; SENTINEL_NEG="$FIX/m0-sentinel.log"; : > "$SENTINEL_NEG"
make_git_sentinel "$NEG_SHIM" "$SENTINEL_NEG"
git init -q --bare -b master "$FIX/m0-origin.git"
git clone -q "$FIX/m0-origin.git" "$FIX/m0-work"
(
  cd "$FIX/m0-work" || exit 1
  git config user.email m0@see1725d.test; git config user.name M0
  echo base > base.txt && git add base.txt && git commit -qm m1
)
PATH="$NEG_SHIM:$PATH" git -C "$FIX/m0-work" push -q origin master 2>/dev/null
if grep -qE '^push ' "$SENTINEL_NEG"; then
  pass "M0a sentinel 记录了 push 调用"
else
  fail "M0a sentinel 未记录 push（A1c/A2d 零调用断言不可信）"
fi
if PATH="$NEG_SHIM:$PATH" git -C "$FIX/m0-work" merge --no-edit nonexistent-ref >/dev/null 2>&1; then
  :  # 不应成功；记录与否由下一断言判定
fi
if grep -qE '^merge ' "$SENTINEL_NEG"; then
  pass "M0b sentinel 记录了 merge 调用"
else
  fail "M0b sentinel 未记录 merge"
fi

section "A1 §B 停用：wb 落后 master 不被自动合并（非重叠）"
WORK_A1=$(build_align_fixture "$FIX/a1" behind)
SENTINEL_A1="$FIX/a1-sentinel.log"; : > "$SENTINEL_A1"
GIT_SHIM="$FIX/a1-shim"; make_git_sentinel "$GIT_SHIM" "$SENTINEL_A1"
MULTICA_SHIM="$FIX/a1-multica"; make_multica_shim "$MULTICA_SHIM" "$WB" "$FIX/a1-metas.log"
: > "$FIX/a1-metas.log"
WB_SHA_BEFORE=$(git -C "$WORK_A1" rev-parse "origin/$WB")
OUT_A1=$(run_align "$WORK_A1" "A1_SUCCESS" "$GIT_SHIM:$MULTICA_SHIM")
RC_A1=$?
if [ "$RC_A1" -eq 0 ]; then
  pass "A1a align exit 0"
else
  fail "A1a align exit=$RC_A1（out: $(printf '%s' "$OUT_A1" | head -c 160)）"
fi
WB_SHA_AFTER=$(git -C "$WORK_A1" rev-parse "origin/$WB")
if [ "$WB_SHA_BEFORE" = "$WB_SHA_AFTER" ]; then
  pass "A1b origin/<wb> 未被改写（无自动 rebase/merge/force 推进）"
else
  fail "A1b origin/<wb> 被自动改写: $WB_SHA_BEFORE -> $WB_SHA_AFTER"
fi
if grep -qE '^(push|rebase|merge) ' "$SENTINEL_A1"; then
  fail "A1c align 期间出现 push/rebase/merge 调用: $(head -3 "$SENTINEL_A1")"
else
  pass "A1c align 期间零 push/rebase/merge 调用"
fi
HEAD_A1=$(git -C "$WORK_A1" rev-parse HEAD)
if [ "$HEAD_A1" = "$WB_SHA_AFTER" ] && [ "$(git -C "$WORK_A1" rev-parse --abbrev-ref '@{upstream}' 2>/dev/null)" = "origin/$WB" ]; then
  pass "A1d HEAD 对齐 origin/<wb> 且 upstream 已设"
else
  fail "A1d HEAD/upstream 未对齐（HEAD=$HEAD_A1 upstream=$(git -C "$WORK_A1" rev-parse --abbrev-ref '@{upstream}' 2>/dev/null)）"
fi
if grep -q "A1_SUCCESS" "$FIX/a1-metas.log" 2>/dev/null || printf '%s' "$OUT_A1" | grep -q "A1_SUCCESS"; then
  pass "A1e success hint 发出"
else
  fail "A1e success hint 缺失"
fi
if [ -s "$FIX/a1-metas.log" ]; then
  fail "A1f align 钉了 blocked metadata: $(cat "$FIX/a1-metas.log")"
else
  pass "A1f 无 metadata 钉"
fi

section "A2 §B 停用：wb 与 master 冲突分叉也不自动处理"
WORK_A2=$(build_align_fixture "$FIX/a2" conflict)
SENTINEL_A2="$FIX/a2-sentinel.log"; : > "$SENTINEL_A2"
GIT_SHIM2="$FIX/a2-shim"; make_git_sentinel "$GIT_SHIM2" "$SENTINEL_A2"
MULTICA_SHIM2="$FIX/a2-multica"; make_multica_shim "$MULTICA_SHIM2" "$WB" "$FIX/a2-metas.log"
: > "$FIX/a2-metas.log"
WB_SHA_BEFORE2=$(git -C "$WORK_A2" rev-parse "origin/$WB")
OUT_A2=$(run_align "$WORK_A2" "A2_SUCCESS" "$GIT_SHIM2:$MULTICA_SHIM2")
RC_A2=$?
if [ "$RC_A2" -eq 0 ] && printf '%s' "$OUT_A2" | grep -q "A2_SUCCESS"; then
  pass "A2a exit 0 且发出 success hint（无 conflict hint）"
else
  fail "A2a 未按新模型输出 success hint（rc=$RC_A2，out: $(printf '%s' "$OUT_A2" | head -c 200)）"
fi
WB_SHA_AFTER2=$(git -C "$WORK_A2" rev-parse "origin/$WB")
if [ "$WB_SHA_BEFORE2" = "$WB_SHA_AFTER2" ]; then
  pass "A2b origin/<wb> 未被改写"
else
  fail "A2b origin/<wb> 被改写"
fi
if [ -s "$FIX/a2-metas.log" ]; then
  fail "A2c 冲突形态钉了 metadata（§B 残留）: $(cat "$FIX/a2-metas.log")"
else
  pass "A2c 无 blocked metadata 钉"
fi
if grep -qE '^(push|rebase|merge) ' "$SENTINEL_A2"; then
  fail "A2d 冲突形态出现 push/rebase/merge 调用: $(head -3 "$SENTINEL_A2")"
else
  pass "A2d 冲突形态零 push/rebase/merge 调用"
fi

section "A3 未推送保护不变（回归钉）"
WORK_A3=$(build_align_fixture "$FIX/a3" behind)
(
  cd "$WORK_A3" || exit 1
  echo local-work > agent.txt && git add agent.txt && git commit -qm "agent wip"
)
MULTICA_SHIM3="$FIX/a3-multica"; make_multica_shim "$MULTICA_SHIM3" "$WB" "$FIX/a3-metas.log"
: > "$FIX/a3-metas.log"
HEAD_BEFORE3=$(git -C "$WORK_A3" rev-parse HEAD)
OUT_A3=$(run_align "$WORK_A3" "A3_SUCCESS" "$FIX/a3-multica")
RC_A3=$?
CTX_A3=$(jq_context "$OUT_A3")
if [ "$RC_A3" -eq 0 ] && printf '%s' "$CTX_A3" | grep -q "本地未推送 commit 保护"; then
  pass "A3a 保护 hint 发出"
else
  fail "A3a 未触发未推送保护（rc=$RC_A3, ctx: $CTX_A3）"
fi
if [ "$(git -C "$WORK_A3" rev-parse HEAD)" = "$HEAD_BEFORE3" ] \
   && git -C "$WORK_A3" log --oneline | grep -q "agent wip"; then
  pass "A3b 本地 commit 保留、HEAD 未动"
else
  fail "A3b 本地 commit 丢失或 HEAD 被移动"
fi

section "A4 工作区保护不变（dirty → stash/reset/pop，回归钉）"
WORK_A4=$(build_align_fixture "$FIX/a4" behind)
MULTICA_SHIM4="$FIX/a4-multica"; make_multica_shim "$MULTICA_SHIM4" "$WB" "$FIX/a4-metas.log"
: > "$FIX/a4-metas.log"
printf 'local dirty line\n' >> "$WORK_A4/base.txt"
OUT_A4=$(run_align "$WORK_A4" "A4_SUCCESS" "$FIX/a4-multica")
RC_A4=$?
if [ "$RC_A4" -eq 0 ] && grep -q "local dirty line" "$WORK_A4/base.txt"; then
  pass "A4a dirty 改动经 stash pop 还原"
else
  fail "A4a dirty 改动丢失或 align 失败（rc=$RC_A4）"
fi
if [ "$(git -C "$WORK_A4" rev-parse HEAD)" = "$(git -C "$WORK_A4" rev-parse "origin/$WB")" ]; then
  pass "A4b HEAD 已对齐 origin/<wb>"
else
  fail "A4b HEAD 未对齐"
fi

# =========================== B 组：收尾 reconcile ===========================

# build_recon_fixture <root> → clone（跟踪 wb）
build_recon_fixture() {
  local root="$1"
  local origin="$root/origin.git" seeder="$root/seeder" work="$root/work"
  git init -q --bare -b master "$origin"
  git clone -q "$origin" "$seeder"
  (
    cd "$seeder"
    git config user.email seeder@see1725d.test
    git config user.name Seeder
    echo base > base.txt && git add base.txt && git commit -qm m1
    git push -q origin master
    git checkout -qb "$WB"
    echo wb > wb.txt && git add wb.txt && git commit -qm "wb base"
    git push -q origin "$WB"
  )
  rm -rf "$seeder"
  git clone -q "$origin" "$work"
  (
    cd "$work"
    git config user.email leader@see1725d.test
    git config user.name Leader
    git checkout -t "origin/$WB" >/dev/null 2>&1
  )
  echo "$work"
}

make_git_sentinel_nolog() {  # 透传 shim，仅记录到给定日志
  make_git_sentinel "$@"
}

section "B1 收尾 reconcile = merge + 普通推送（干净合入）"
WORK_B1=$(build_recon_fixture "$FIX/b1")
(
  cd "$WORK_B1" || exit 1
  git checkout -q master
  echo "master advance" > master-only.txt
  git add master-only.txt && git commit -qm "master advance"
  git push -q origin master
  git checkout -q "$WB"
)
SENTINEL_B1="$FIX/b1-sentinel.log"; : > "$SENTINEL_B1"
GIT_SHIM_B1="$FIX/b1-shim"; make_git_sentinel_nolog "$GIT_SHIM_B1" "$SENTINEL_B1"
OUT_B1=$( cd "$WORK_B1" && PATH="$GIT_SHIM_B1:$PATH" bash "$RECONCILE" "$WB" 2>&1 )
RC_B1=$?
if [ "$RC_B1" -eq 0 ]; then
  pass "B1a reconcile exit 0"
else
  fail "B1a reconcile exit=$RC_B1（out: $(printf '%s' "$OUT_B1" | head -c 200)）"
fi
git -C "$WORK_B1" fetch -q origin 2>/dev/null
if git -C "$WORK_B1" merge-base --is-ancestor "origin/master" "origin/$WB"; then
  pass "B1b origin/<wb> 已含 origin/master"
else
  fail "B1b origin/<wb> 未含 origin/master"
fi
PARENTS_B1=$(git -C "$WORK_B1" rev-list --parents -n 1 "origin/$WB" | wc -w)
if [ "$PARENTS_B1" -eq 3 ]; then  # commit 本身 + 2 个 parent
  pass "B1c wb tip 为 merge commit（双 parent）"
else
  fail "B1c wb tip 非 merge commit（commit+parents 词数=$PARENTS_B1，期望 3；rebase 模型为 2）"
fi
if grep -qE '^rebase ' "$SENTINEL_B1"; then
  fail "B1d reconcile 期间出现 rebase"
else
  pass "B1d 零 rebase"
fi
if grep -E '^push ' "$SENTINEL_B1" | grep -q -- '--force'; then
  fail "B1e reconcile 使用了 force 推送: $(grep -E '^push ' "$SENTINEL_B1" | head -2)"
else
  pass "B1e 推送为普通推送（无 --force）"
fi
if git -C "$WORK_B1" rev-parse --verify "reconcile/${WB//\//-}" >/dev/null 2>&1; then
  fail "B1f reconcile 分支未清理"
else
  pass "B1f reconcile 分支已清理"
fi

section "B2 收尾 reconcile 冲突可恢复（merge --continue 通路）"
WORK_B2=$(build_recon_fixture "$FIX/b2")
(
  cd "$WORK_B2" || exit 1
  git checkout -q master
  printf 'line one\n' > conflict.txt && git add conflict.txt && git commit -qm "master conflict"
  git push -q origin master
  git checkout -q "$WB"
  printf 'line two\n' > conflict.txt && git add conflict.txt && git commit -qm "wb conflict"
  git push -q origin "$WB"
)
SENTINEL_B2="$FIX/b2-sentinel.log"; : > "$SENTINEL_B2"
GIT_SHIM_B2="$FIX/b2-shim"; make_git_sentinel_nolog "$GIT_SHIM_B2" "$SENTINEL_B2"
cd "$WORK_B2" && PATH="$GIT_SHIM_B2:$PATH" bash "$RECONCILE" "$WB" >/dev/null 2>&1
RC_B2=$?
cd "$ROOT"
if [ "$RC_B2" -eq 1 ]; then
  pass "B2a 冲突：reconcile exit 1"
else
  fail "B2a 期望 exit 1（got $RC_B2）"
fi
RECON_B2="reconcile/${WB//\//-}"
if git -C "$WORK_B2" rev-parse --verify "$RECON_B2" >/dev/null 2>&1; then
  pass "B2b reconcile 分支保留"
else
  fail "B2b reconcile 分支丢失"
fi
(
  cd "$WORK_B2" || exit 1
  git checkout -q "$RECON_B2"
  printf 'line one\nline two\n' > conflict.txt
  git add conflict.txt
  GIT_EDITOR=true git merge --continue >/dev/null 2>&1
)
( cd "$WORK_B2" && PATH="$GIT_SHIM_B2:$PATH" bash "$RECONCILE" --continue "$WB" >/dev/null 2>&1 )
RC_B2C=$?
if [ "$RC_B2C" -eq 0 ]; then
  pass "B2c --continue 冲突解决后 exit 0"
else
  fail "B2c --continue exit=$RC_B2C"
fi
git -C "$WORK_B2" fetch -q origin 2>/dev/null
if git -C "$WORK_B2" merge-base --is-ancestor "origin/master" "origin/$WB"; then
  pass "B2d origin/<wb> 已含 origin/master"
else
  fail "B2d origin/<wb> 未含 origin/master"
fi
if grep -E '^push ' "$SENTINEL_B2" | grep -q -- '--force'; then
  fail "B2e --continue 使用了 force 推送"
else
  pass "B2e 推送为普通推送（无 --force）"
fi
if git -C "$WORK_B2" rev-parse --verify "$RECON_B2" >/dev/null 2>&1; then
  fail "B2f reconcile 分支未清理"
else
  pass "B2f reconcile 分支已清理"
fi

section "B2b L1：人工仅 git add 未收尾时，--continue 由脚本 git commit --no-edit 收尾"
WORK_B2B=$(build_recon_fixture "$FIX/b2b")
(
  cd "$WORK_B2B" || exit 1
  git checkout -q master
  printf 'line one\n' > conflict.txt && git add conflict.txt && git commit -qm "master conflict"
  git push -q origin master
  git checkout -q "$WB"
  printf 'line two\n' > conflict.txt && git add conflict.txt && git commit -qm "wb conflict"
  git push -q origin "$WB"
)
cd "$WORK_B2B" && bash "$RECONCILE" "$WB" >/dev/null 2>&1; RC_B2B=$?
cd "$ROOT"
if [ "$RC_B2B" -eq 1 ]; then
  pass "B2b1 冲突：reconcile exit 1"
else
  fail "B2b1 期望 exit 1（got $RC_B2B）"
fi
RECON_B2B="reconcile/${WB//\//-}"
# 人工解决并 git add，但【不】执行 merge --continue —— merge 仍进行中
(
  cd "$WORK_B2B" || exit 1
  git checkout -q "$RECON_B2B"
  printf 'line one\nline two\n' > conflict.txt
  git add conflict.txt
)
if ( cd "$WORK_B2B" && [ -f "$(git rev-parse --git-dir)/MERGE_HEAD" ] ); then
  pass "B2b2 前置：merge 未收尾（MERGE_HEAD 在位）"
else
  fail "B2b2 前置失败：MERGE_HEAD 不在位"
fi
( cd "$WORK_B2B" && bash "$RECONCILE" --continue "$WB" >/dev/null 2>&1 ); RC_B2BC=$?
if [ "$RC_B2BC" -eq 0 ]; then
  pass "B2b3 脚本 git commit --no-edit 收尾 merge 后 --continue exit 0"
else
  fail "B2b3 --continue exit=$RC_B2BC"
fi
git -C "$WORK_B2B" fetch -q origin 2>/dev/null
if git -C "$WORK_B2B" merge-base --is-ancestor "origin/master" "origin/$WB"; then
  pass "B2b4 origin/<wb> 已含 origin/master"
else
  fail "B2b4 origin/<wb> 未含 origin/master"
fi
if git -C "$WORK_B2B" rev-parse --verify "$RECON_B2B" >/dev/null 2>&1; then
  fail "B2b5 reconcile 分支未清理"
else
  pass "B2b5 reconcile 分支已清理"
fi

section "B3 收尾 reconcile 远端抢先可恢复（普通推送被拒 → 重跑成功）"
WORK_B3=$(build_recon_fixture "$FIX/b3")
RACER_B3="$FIX/b3-racer"
git clone -q "$FIX/b3/origin.git" "$RACER_B3"
(
  cd "$RACER_B3" || exit 1
  git config user.email racer@see1725d.test
  git config user.name Racer
  git checkout -q -t "origin/$WB" >/dev/null 2>&1
  echo racer > racer.txt && git add racer.txt && git commit -qm "racer commit"
)
(
  cd "$WORK_B3" || exit 1
  git checkout -q master
  echo "master advance" > master-only.txt
  git add master-only.txt && git commit -qm "master advance"
  git push -q origin master
  git checkout -q "$WB"
  # pre-push 注入：首次推送前 racer 抢先推进 origin/<wb>
  cat > .git/hooks/pre-push <<EOF
#!/bin/bash
set -e
if [ -f "$FIX/.race_done" ]; then
  exit 0
fi
git -C "$RACER_B3" push origin "HEAD:refs/heads/$WB" >/dev/null 2>&1
touch "$FIX/.race_done"
exit 0
EOF
  chmod +x .git/hooks/pre-push
)
SENTINEL_B3="$FIX/b3-sentinel.log"; : > "$SENTINEL_B3"
GIT_SHIM_B3="$FIX/b3-shim"; make_git_sentinel_nolog "$GIT_SHIM_B3" "$SENTINEL_B3"
cd "$WORK_B3" && PATH="$GIT_SHIM_B3:$PATH" bash "$RECONCILE" "$WB" >/dev/null 2>&1
RC_B3=$?
cd "$ROOT"
if [ "$RC_B3" -eq 2 ]; then
  pass "B3a 远端抢先：普通推送被拒 exit 2"
else
  fail "B3a 期望 exit 2（got $RC_B3）"
fi
RACER_SHA_B3=$(git -C "$RACER_B3" rev-parse HEAD)
if [ "$(git -C "$FIX/b3/origin.git" rev-parse "refs/heads/$WB")" = "$RACER_SHA_B3" ]; then
  pass "B3a-pre race 注入生效（origin/<wb> = racer tip）"
else
  fail "B3a-pre race 注入未生效（fixture 前置失败）"
fi
rm -f "$WORK_B3/.git/hooks/pre-push"
cd "$WORK_B3" && PATH="$GIT_SHIM_B3:$PATH" bash "$RECONCILE" "$WB" >/dev/null 2>&1
RC_B3R=$?
cd "$ROOT"
if [ "$RC_B3R" -eq 0 ]; then
  pass "B3b 重跑成功 exit 0"
else
  fail "B3b 重跑 exit=$RC_B3R"
fi
git -C "$WORK_B3" fetch -q origin 2>/dev/null
if git -C "$WORK_B3" merge-base --is-ancestor "origin/master" "origin/$WB" \
   && git -C "$WORK_B3" log --format=%H "origin/$WB" | grep -qx "$RACER_SHA_B3"; then
  pass "B3c origin/<wb> 同时含 master 与 racer 的提交（无丢失）"
else
  fail "B3c origin/<wb> 缺 master 或 racer 提交（racer=$RACER_SHA_B3）"
fi
if grep -E '^push ' "$SENTINEL_B3" | grep -q -- '--force'; then
  fail "B3d 全程出现 force 推送"
else
  pass "B3d 全程普通推送（无 --force）"
fi

section "B4 H1：冲突解决后远端抢先（--continue 原地追赶，人工解冲突结果不丢）"
WORK_B4=$(build_recon_fixture "$FIX/b4")
(
  cd "$WORK_B4" || exit 1
  git checkout -q master
  printf 'line one\n' > conflict.txt && git add conflict.txt && git commit -qm "master conflict"
  git push -q origin master
  git checkout -q "$WB"
  printf 'line two\n' > conflict.txt && git add conflict.txt && git commit -qm "wb conflict"
  git push -q origin "$WB"
)
cd "$WORK_B4" && bash "$RECONCILE" "$WB" >/dev/null 2>&1; RC_B4N=$?
cd "$ROOT"
if [ "$RC_B4N" -eq 1 ]; then
  pass "B4a 冲突：normal exit 1"
else
  fail "B4a 期望 exit 1（got $RC_B4N）"
fi
# racer 在 work 的 wb 冲突推完之后 clone/推送（非冲突文件），模拟冲突解决期间抢先
RACER_B4="$FIX/b4-racer"
git clone -q "$FIX/b4/origin.git" "$RACER_B4"
(
  cd "$RACER_B4" || exit 1
  git config user.email racer@see1725d.test
  git config user.name Racer
  git checkout -q -t "origin/$WB" >/dev/null 2>&1
  echo racer > racer.txt && git add racer.txt && git commit -qm "racer commit"
  git push -q origin "$WB"
) || { fail "B4a-pre racer 推送失败"; }
RACER_SHA_B4=$(git -C "$RACER_B4" rev-parse HEAD)
RECON_B4="reconcile/${WB//\//-}"
# 人工解冲突并完整收尾 merge
(
  cd "$WORK_B4" || exit 1
  git checkout -q "$RECON_B4"
  printf 'line one\nline two\n' > conflict.txt
  git add conflict.txt
  GIT_EDITOR=true git merge --continue >/dev/null 2>&1
) || { fail "B4a-pre 人工解冲突收尾失败"; }
RESOLVED_SHA_B4=$(git -C "$WORK_B4" rev-parse "$RECON_B4")
SENTINEL_B4="$FIX/b4-sentinel.log"; : > "$SENTINEL_B4"
GIT_SHIM_B4="$FIX/b4-shim"; make_git_sentinel_nolog "$GIT_SHIM_B4" "$SENTINEL_B4"
( cd "$WORK_B4" && PATH="$GIT_SHIM_B4:$PATH" bash "$RECONCILE" --continue "$WB" >/dev/null 2>&1 ); RC_B4C=$?
if [ "$RC_B4C" -eq 0 ]; then
  pass "B4b 远端抢先下 --continue exit 0（原地追赶 merge + 重推）"
else
  fail "B4b --continue exit=$RC_B4C"
fi
git -C "$WORK_B4" fetch -q origin 2>/dev/null
if git -C "$WORK_B4" merge-base --is-ancestor "$RESOLVED_SHA_B4" "origin/$WB"; then
  pass "B4c 人工解冲突提交保留在 origin/<wb>"
else
  fail "B4c 人工解冲突提交丢失（H1 回潮）"
fi
if git -C "$WORK_B4" log --format=%H "origin/$WB" | grep -qx "$RACER_SHA_B4"; then
  pass "B4d racer 提交保留在 origin/<wb>"
else
  fail "B4d racer 提交丢失"
fi
if git -C "$WORK_B4" merge-base --is-ancestor "origin/master" "origin/$WB"; then
  pass "B4e origin/<wb> 已含 origin/master"
else
  fail "B4e origin/<wb> 未含 origin/master"
fi
if git -C "$WORK_B4" rev-parse --verify "$RECON_B4" >/dev/null 2>&1; then
  fail "B4f 成功后 reconcile 分支未清理"
else
  pass "B4f 成功后 reconcile 分支已清理"
fi
if grep -E '^push ' "$SENTINEL_B4" | grep -q -- '--force'; then
  fail "B4g 追赶过程出现 force 推送"
else
  pass "B4g 追赶全程普通推送（无 --force）"
fi

section "B4b H1：追赶 merge 再冲突（exit 1 分支保留，人工解冲突提交可达）"
WORK_B4B=$(build_recon_fixture "$FIX/b4b")
(
  cd "$WORK_B4B" || exit 1
  git checkout -q master
  printf 'line one\n' > conflict.txt && git add conflict.txt && git commit -qm "master conflict"
  git push -q origin master
  git checkout -q "$WB"
  printf 'line two\n' > conflict.txt && git add conflict.txt && git commit -qm "wb conflict"
  git push -q origin "$WB"
)
cd "$WORK_B4B" && bash "$RECONCILE" "$WB" >/dev/null 2>&1; RC_B4BN=$?
cd "$ROOT"
if [ "$RC_B4BN" -eq 1 ]; then
  pass "B4b1 冲突：normal exit 1"
else
  fail "B4b1 期望 exit 1（got $RC_B4BN）"
fi
# racer 推同文件冲突改动（基于 wb conflict tip）
RACER_B4B="$FIX/b4b-racer"
git clone -q "$FIX/b4b/origin.git" "$RACER_B4B"
(
  cd "$RACER_B4B" || exit 1
  git config user.email racer@see1725d.test
  git config user.name Racer
  git checkout -q -t "origin/$WB" >/dev/null 2>&1
  printf 'racer line\n' > conflict.txt && git add conflict.txt && git commit -qm "racer conflict"
  git push -q origin "$WB"
) || { fail "B4b-pre racer 推送失败"; }
RACER_SHA_B4B=$(git -C "$RACER_B4B" rev-parse HEAD)
RECON_B4B="reconcile/${WB//\//-}"
(
  cd "$WORK_B4B" || exit 1
  git checkout -q "$RECON_B4B"
  printf 'line one\nline two\n' > conflict.txt
  git add conflict.txt
  GIT_EDITOR=true git merge --continue >/dev/null 2>&1
) || { fail "B4b-pre 人工解冲突收尾失败"; }
RESOLVED_SHA_B4B=$(git -C "$WORK_B4B" rev-parse "$RECON_B4B")
( cd "$WORK_B4B" && bash "$RECONCILE" --continue "$WB" >/dev/null 2>&1 ); RC_B4BC=$?
if [ "$RC_B4BC" -eq 1 ]; then
  pass "B4b2 追赶 merge 与 racer 改动冲突：exit 1"
else
  fail "B4b2 期望 exit 1（got $RC_B4BC）"
fi
if git -C "$WORK_B4B" rev-parse --verify "$RECON_B4B" >/dev/null 2>&1; then
  pass "B4b3 reconcile 分支保留"
else
  fail "B4b3 reconcile 分支被删（人工结果丢失）"
fi
if git -C "$WORK_B4B" merge-base --is-ancestor "$RESOLVED_SHA_B4B" "$RECON_B4B"; then
  pass "B4b4 人工解冲突提交仍可达"
else
  fail "B4b4 人工解冲突提交不可达（H1 回潮）"
fi
# 人工解追赶冲突（三方合并结果）并收尾，再次 --continue → 成功
(
  cd "$WORK_B4B" || exit 1
  git checkout -q "$RECON_B4B"
  printf 'line one\nline two\nracer line\n' > conflict.txt
  git add conflict.txt
  GIT_EDITOR=true git merge --continue >/dev/null 2>&1
) || { fail "B4b-pre2 追赶冲突解决失败"; }
( cd "$WORK_B4B" && bash "$RECONCILE" --continue "$WB" >/dev/null 2>&1 ); RC_B4BC2=$?
if [ "$RC_B4BC2" -eq 0 ]; then
  pass "B4b5 追赶冲突解决后 --continue exit 0"
else
  fail "B4b5 --continue exit=$RC_B4BC2"
fi
git -C "$WORK_B4B" fetch -q origin 2>/dev/null
if git -C "$WORK_B4B" merge-base --is-ancestor "$RESOLVED_SHA_B4B" "origin/$WB" \
   && git -C "$WORK_B4B" log --format=%H "origin/$WB" | grep -qx "$RACER_SHA_B4B" \
   && git -C "$WORK_B4B" merge-base --is-ancestor "origin/master" "origin/$WB"; then
  pass "B4b6 origin/<wb> 同时保留人工解冲突提交、racer 提交与 master"
else
  fail "B4b6 origin/<wb> 丢失人工解冲突/racer/master 之一"
fi

# =========================== C 组：auto-pr-on-stop ===========================

section "C1 auto-pr 远端抢先修复改 merge（不再 rebase）"
WORK_C1="$FIX/c1-work"
ORIGIN_C1="$FIX/c1-origin.git"
RACER_C1="$FIX/c1-racer"
git init -q --bare -b master "$ORIGIN_C1"
git clone -q "$ORIGIN_C1" "$WORK_C1"
(
  cd "$WORK_C1" || exit 1
  git config user.email agent@see1725d.test
  git config user.name Agent
  echo base > base.txt && git add base.txt && git commit -qm m1
  git push -q origin master
  # 预置共享分支（racer 已推进）
  git checkout -qb "$WB"
  echo wbseed > wbseed.txt && git add wbseed.txt && git commit -qm "wb seed"
  git push -q origin "$WB"
  git checkout -q master
)
git clone -q "$ORIGIN_C1" "$RACER_C1"
(
  cd "$RACER_C1" || exit 1
  git config user.email racer@see1725d.test
  git config user.name Racer
  git checkout -q -t "origin/$WB" >/dev/null 2>&1
  echo racer > racer.txt && git add racer.txt && git commit -qm "racer advance"
  git push -q origin "$WB"
)
# agent 分支：领先 master 一提交（未推送），不含 racer
(
  cd "$WORK_C1" || exit 1
  git checkout -qb agent/see1725x master
  echo agent > agent.txt && git add agent.txt && git commit -qm "agent commit ahead"
)
SENTINEL_C1="$FIX/c1-sentinel.log"; : > "$SENTINEL_C1"
GIT_SHIM_C1="$FIX/c1-shim"; make_git_sentinel "$GIT_SHIM_C1" "$SENTINEL_C1"
MULTICA_C1="$FIX/c1-multica"; make_multica_shim "$MULTICA_C1" "$WB" "$FIX/c1-metas.log"
: > "$FIX/c1-metas.log"
OUT_C1=$( cd "$WORK_C1" && printf '%s' '{"stop_hook_active": false}' | \
  env PATH="$GIT_SHIM_C1:$MULTICA_C1:$PATH" TEMP="$SANDBOX_TEMP" \
      MULTICA_TASK_ID="task-see1725c1" bash "$AUTO_PR" 2>&1 )
RC_C1=$?
if [ "$RC_C1" -eq 0 ]; then
  pass "C1a auto-pr exit 0"
else
  fail "C1a auto-pr exit=$RC_C1（out: $(printf '%s' "$OUT_C1" | head -c 200)）"
fi
git -C "$WORK_C1" fetch -q origin 2>/dev/null
LOCAL_COMMIT_C1=$(git -C "$WORK_C1" rev-parse HEAD)
if git -C "$WORK_C1" merge-base --is-ancestor "$LOCAL_COMMIT_C1" "origin/$WB"; then
  pass "C1b 本地 commit 已推上 origin/<wb>（修复后重试成功）"
else
  fail "C1b 本地 commit 未推上 origin/<wb>（远端抢先未修复）"
fi
PARENTS_C1=$(git -C "$WORK_C1" rev-list --parents -n 1 "origin/$WB" | wc -w)
if [ "$PARENTS_C1" -eq 3 ]; then
  pass "C1c 修复产生 merge commit（wb tip 双 parent）"
else
  fail "C1c wb tip 非 merge commit（commit+parents 词数=$PARENTS_C1，期望 3；rebase 模型为 2）"
fi
if grep -qE '^rebase ' "$SENTINEL_C1"; then
  fail "C1d auto-pr 修复路径出现 rebase: $(grep -E '^rebase ' "$SENTINEL_C1" | head -2)"
else
  pass "C1d 零 rebase"
fi
if grep -E '^push ' "$SENTINEL_C1" | grep -q -- '--force'; then
  fail "C1e auto-pr 出现 force 推送"
else
  pass "C1e 无 force 推送"
fi

echo ""
if [ "$FAIL" -eq 0 ]; then
  echo "SEE-1725 §SPEC-102 suite: ALL PASS ($PASS)"
  exit 0
fi
echo "SEE-1725 §SPEC-102 suite: FAIL ($FAIL of $((PASS+FAIL)))"
exit 1
