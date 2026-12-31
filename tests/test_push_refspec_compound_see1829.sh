#!/bin/bash
# test_push_refspec_compound_see1829.sh
# SEE-1829 §SPEC-024: push_refspec 复合命令误拦修复（直接驱动真实 when-ops.js）。
#
# 根因（一句话）：分段器/括号切分器把双引号状态写成了 `inDouble = !inSingle`
# （应为 !inDouble），第一个双引号后 inDouble 永真，后续 `;` 与换行不再分段，
# push 实例的 tail 把后续命令（如 `gh pr create --base main` 的 main）吞成自己的
# refspec；注释不处理时，注释里的撇号又会把换行吞进单引号态。
#
# 本套件直接 require 真实 packages/engine/unified/when-ops.js，经 createEvaluator
# 求值 push_refspec（kind=master 与 kind=force），无外部依赖，CI 常设执行。
#
# 覆盖：
#   A. 反例（须判 false）：被拦真实命令（heredoc 复合）、行尾注释撇号反例、
#      注释含双引号/括号/裸 main 词、后续命令带 -f、注释藏第二 push 不算前 push 参数；
#   B. 正例不回退（须判 true/false 各归其位）：直推 master/main 首/中/尾段、
#      强推首/中/尾段（-f/--force/+refspec）、git -C 目录直推、--delete 豁免、
#      注释隐藏的 git push 仍按既有口径判（SEE-1530）、单条命令判定不变。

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

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WHEN_OPS="$REPO_ROOT/packages/engine/unified/when-ops.js"

[ -f "$WHEN_OPS" ] || { echo "FATAL: when-ops.js missing: $WHEN_OPS"; exit 1; }

# eval_refspec <kind:master|force> <expected:true|false> <label> <command via stdin>
eval_refspec() {
    local kind="$1" expected="$2" label="$3" cmd got
    cmd="$(cat)"
    got=$(WHEN_OPS="$WHEN_OPS" KIND="$kind" CMD="$cmd" node -e '
const { createEvaluator } = require(process.env.WHEN_OPS);
const kind = process.env.KIND;
const node = {
  op: "push_refspec",
  kind,
  exclude: "(^|\\s)--delete(\\s|$)|(^|\\s)-d(\\s|$)",
};
const ev = createEvaluator(
  { tool_name: "Bash", tool_input: { command: process.env.CMD }, hook_event_name: "PreToolUse" },
  { cwd: process.cwd(), projectRoot: process.cwd(), taskId: "" }
);
process.stdout.write(ev.evaluate(node) ? "true" : "false");
' 2>&1)
    if [ "$got" = "$expected" ]; then
        pass "$label"
    else
        fail "$label (kind=$kind expected=$expected got='$got')"
    fi
}

check_both_false() {
    local label="$1" cmd="$2"
    eval_refspec master false "$label [master=false]" <<< "$cmd"
    eval_refspec force false "$label [force=false]" <<< "$cmd"
}

check_master_true() {
    local label="$1" cmd="$2"
    eval_refspec master true "$label [master=true]" <<< "$cmd"
}

check_force_true() {
    local label="$1" cmd="$2"
    eval_refspec force true "$label [force=true]" <<< "$cmd"
}

echo "============================================"
echo "  SEE-1829 §SPEC-024 push_refspec compound suite"
echo "  Date: $(date -Iseconds)"
echo "============================================"

separator "A. false positives — ordinary push to non-protected branch"

# A1: 被拦的原始命令（我 2026-12-31 18:38 实际被拦截的完整复合命令，含 heredoc 与 gh pr create --base main）
ORIG_CMD='tail -2 /tmp/g-assets.log | head -1; git push origin "HEAD:refs/heads/shared/SEE-1829" 2>&1 | tail -1; echo "PUSH=$?"; git ls-remote origin refs/heads/shared/SEE-1829; "$MULTICA_GH_PATH" pr create --repo Popkit-Games/dev-forge-assets --draft --base main --head shared/SEE-1829 --title "fix(hooks): t" --body "$(cat <<'"'"'EOF'"'"'
## 摘要

body line
EOF
)" 2>&1 | tail -1; date -Iseconds'
check_both_false "A1 blocked real command (heredoc + pr create --base main)" "$ORIG_CMD"

# A2: Leader 2026-12-31 20:28 实测反例：推送 + 行尾注释撇号 + 换行 gh pr create --base main
LEADER_CMD='git push origin "HEAD:refs/heads/shared/SEE-1829" # push to agent'"'"'s branch
gh pr create --base main --head shared/SEE-1829'
check_both_false "A2 Leader counterexample (apostrophe in line-end comment + next-line pr create)" "$LEADER_CMD"

# A3: 注释含双引号与括号
C3='git push origin "HEAD:refs/heads/shared/SEE-1829" # "quoted main" (note)
git commit -m "x"'
check_both_false "A3 double quote and parens inside comment" "$C3"

# A4: 注释裸词 main/master 不得并进前一个 push 的 refspec
C4='git push origin "HEAD:refs/heads/shared/SEE-1829" # later merge to main and master'
check_both_false "A4 bare main/master words inside trailing comment" "$C4"

# A5: 后续命令带 -f（普通参数，非 git push 的强推旗标）
C5='git push origin "HEAD:refs/heads/shared/SEE-1829" && ls -f
echo done'
check_both_false "A5 next command flag -f not attributed to push [force]" "$C5"

# A6: 前置双引号命令分段正常
C6='echo "done"; git push origin "HEAD:refs/heads/shared/SEE-1829"'
check_both_false "A6 double-quoted preceding segment does not glue push segment" "$C6"

separator "C. D-1 回归——push 引号参数里的转义引号与 # 不是注释（QA 6ebff78 HIGH 复现）"

# C1: push-option 引号值内含转义引号与 # —— 尾部 refspec 不得被注释截断（真实 master push 判真）
check_master_true "C1 quoted option with escaped quote and #, real master push" 'git push -o "a\" # b" origin master'
eval_refspec force false "C1b same command is not a force push [force=false]" <<< 'git push -o "a\" # b" origin master'

# C2: 同形引号参数 + -f 强推非保护分支（force 判真，master 判假）
check_force_true "C2 quoted option with escaped quote and #, force push" 'git push -o "a\" # b" -f origin feature'
eval_refspec master false "C2b same command is not a master push [master=false]" <<< 'git push -o "a\" # b" -f origin feature'

# C3: --push-option= 值内含转义引号与 #，直推 HEAD:refs/heads/main 判真
check_master_true "C3 --push-option= quoted value, push to refs/heads/main" 'git push --push-option="x\" # y" origin HEAD:refs/heads/main'
eval_refspec force false "C3b same command is not a force push [force=false]" <<< 'git push --push-option="x\" # y" origin HEAD:refs/heads/main'

separator "B. true-positive semantics preserved (SEE-1516 / SEE-1530)"

# B1: 直推 master/main 首、中、尾段（含双引号前置）
check_master_true "B1a push master at first segment" 'git push origin master; echo ok'
check_master_true "B1b push main at middle segment" 'echo a; git push origin main; echo b'
check_master_true "B1c push master at last segment" 'echo a && git push origin master'
check_master_true "B1d double-quoted segment before master push" 'echo "a"; git push origin master'
check_master_true "B1e newline-separated push master after comment line" '# heading comment
git push origin "HEAD:refs/heads/master"'

# B2: 强推首、中、尾段
check_force_true "B2a force -f at first segment" 'git push -f origin shared/x; echo ok'
check_force_true "B2b force --force at middle segment" 'echo a; git push origin shared/x --force; echo b'
check_force_true "B2c force cluster at last segment" 'echo a && git push -uf origin shared/x'
check_force_true "B2d +refspec force form" 'echo "a"; git push origin +HEAD:refs/heads/shared/x'

# B3: -C 目录直推
check_master_true "B3 git -C dir push to master" 'git -C /some/dir push origin master'

# B4: --delete / -d 豁免不回退
eval_refspec master false "B4a --delete master exempt [master=false]" <<< 'git push origin --delete master'
eval_refspec master false "B4b -d master exempt [master=false]" <<< 'git push origin -d master'

# B5: 注释里隐藏的 git push 仍按既有口径判（SEE-1530 定案），但不进前一个 push 的参数
check_master_true "B5a hidden git push in trailing comment still judged" 'git push origin HEAD:refs/heads/shared/x # git push origin master'
check_master_true "B5b hidden push after other comment text still judged" 'git push origin HEAD:refs/heads/shared/x # merge next: git push origin main'

# B6: 单条命令既有判定不变
check_master_true "B6a single push main" 'git push origin main'
eval_refspec master false "B6b single push to non-protected branch" <<< 'git push origin feature-x'
check_force_true "B6c single push --force" 'git push --force origin feature-x'
eval_refspec force false "B6d single ordinary push force=false" <<< 'git push origin feature-x'

echo ""
echo "Results: PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}OVERALL: PASS${NC}"
    exit 0
else
    echo -e "${RED}OVERALL: FAIL${NC}"
    exit 1
fi
