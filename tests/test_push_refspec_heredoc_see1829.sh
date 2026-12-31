#!/bin/bash
# test_push_refspec_heredoc_see1829.sh
# SEE-1829 §SPEC-025: heredoc 按 shell 语义处理（直接驱动真实 when-ops.js）。
#
# 现状根因（一句话）：extractCommandsWithSeps 用正则把「第一个 heredoc 运算符
# 之后到命令末尾」整段剥掉，heredoc 结束之后的真实命令（直推主干、强推）因此
# 全部漏判。
#
# 修复契约（§SPEC-025）：
#   - heredoc 正文不当命令：写文件/写正文用的正文里出现 `git push … master` 仍判假；
#   - heredoc 结束之后的内容照常参与判定：之后的直推主干与强推判真；
#   - 正文被直接交给解释器（bash / sh / eval / source / . 且可带 -s 等旗标）时，
#     正文按命令逐行判定，直推与强推判真；
#   - 定界符规则同 shell（整行等于定界符结束、`<<-` 忽略行首制表符、未闭合到
#     命令末尾）；一条命令里多个 heredoc 逐个处理；
#   - 既有 `cat <<X` 接管道形态与其它既有判定不变；
#   - 间接形态（eval "$(cat <<X)"、经管道交给 bash、`bash <<< …`）维持现状不判。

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

# eval_refspec <kind> <expected:true|false> <label>，命令文本经 stdin 传入
eval_refspec() {
    local kind="$1" expected="$2" label="$3" got
    got=$(WHEN_OPS="$WHEN_OPS" KIND="$kind" CMD="$(cat)" node -e '
const { createEvaluator } = require(process.env.WHEN_OPS);
const node = {
  op: "push_refspec",
  kind: process.env.KIND,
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

# expect_true/false <kind> <label> <command> — 多行命令免转义直传
expect_true() {
    local kind="$1" label="$2" cmd="$3"
    eval_refspec "$kind" true "$label" <<< "$cmd"
}

expect_false() {
    local kind="$1" label="$2" cmd="$3"
    eval_refspec "$kind" false "$label" <<< "$cmd"
}

echo "============================================"
echo "  SEE-1829 §SPEC-025 heredoc suite"
echo "  Date: $(date -Iseconds)"
echo "============================================"

separator "T. heredoc 之后与解释器正文内的真实推送判真"

# T1: Leader 反例——写文件 heredoc 结束后直推主干
expect_true master "T1 push master after write-file heredoc ends" 'cat > f <<EOF
text
EOF
git push origin master'

# T2: 写文件 heredoc 结束后强推
expect_true force "T2 push --force after heredoc ends" 'cat > f <<EOF
text
EOF
git push origin feature-x --force'

# T3: 正文直接交给 bash（带引号定界符）→ 正文内直推判真
expect_true master "T3 push master inside bash heredoc body" 'bash <<'"'"'EOF'"'"'
git push origin master
EOF'

# T4: bash -s 旗标 + 正文内强推判真
expect_true force "T4 force push inside bash -s heredoc body" 'bash -s <<EOF
git push origin feature-x -f
EOF'

# T5: 正文交给 sh 判真
expect_true master "T5 push main inside sh heredoc body" 'sh <<EOF
git push origin main
EOF'

# T6: 正文交给 eval 判真
expect_true master "T6 push master inside eval heredoc body" 'eval <<EOF
git push origin master
EOF'

# T7: 正文交给 source 判真
expect_true master "T7 push master inside source heredoc body" 'source <<EOF
git push origin master
EOF'

# T8: 一条命令里多个 heredoc，最后一个 EOF 之后直推
expect_true master "T8 multiple heredocs, push after last delimiter" 'cat > a <<A
git push origin master words in body
A
cat > b <<B
more words
B
git push origin master'

# T9: heredoc 之后的中段直推
expect_true master "T9 push master in middle segment after heredoc" 'cat > f <<EOF
x
EOF
echo a; git push origin main; echo b'

# T10: <<- 忽略行首制表符 + 解释器正文判真
expect_true master "T10 <<- tab-stripped delimiter, bash body push judged" 'bash <<-EOF
		git push origin master
		EOF'

# T11: 未闭合 heredoc 交给解释器 → 正文到命令末尾判真
expect_true master "T11 unterminated bash body push judged" 'bash <<EOF
git push origin master'

# T12: 双引号定界符交给解释器判真
expect_true master "T12 double-quoted delimiter, bash body push judged" 'bash <<"X"
git push origin master
X'

separator "T2. 引号内与注释里的 << 不是 heredoc 运算符（后续命令不丢）"

# T13: echo 引号参数里带 <<EOF，其后直推主干判真
expect_true master "T13 <<EOF inside quoted echo arg, push after still judged" 'echo "<<EOF"; git push origin master'

# T14: 引号参数含转义引号与 <<EOF，其后直推主干判真
expect_true master "T14 escaped quote plus <<EOF in quoted arg, push after judged" 'echo "a\" <<EOF b"; git push origin master'

# T15: 注释里带 <<EOF，注释后的直推主干判真
expect_true master "T15 <<EOF inside comment, push after still judged" '# see <<EOF docs
git push origin master'

separator "G. 第二次退回回归——算术左移/转义定界符/包装解释器/<<- 空格缩进"

# G1a: 算术展开无空格左移 $((1<<2)) 后换行直推主干（HIGH 回退复现，两 kind）
expect_true master "G1a \$((1<<2)) shift not heredoc, push after judged [master]" 'echo $((1<<2))
git push origin master'
expect_false force "G1a2 same command [force=false]" 'echo $((1<<2))
git push origin master'

# G1b: 带空格的算术展开
expect_true master "G1b \$(( 1 << 2 )) shift, push after judged [master]" 'echo $(( 1 << 2 ))
git push origin master'
expect_false force "G1b2 same command [force=false]" 'echo $(( 1 << 2 ))
git push origin master'

# G1c: 赋值形态 x=$(( a << 2 )) 后强推
expect_true force "G1c x=\$(( a << 2 )) shift, force push after judged [force]" 'x=$(( a << 2 ))
git push origin feature-x --force'
expect_false master "G1c2 same command [master=false]" 'x=$(( a << 2 ))
git push origin feature-x --force'

# G1d: 算术命令 (( n = 1 << 2 )) 后直推
expect_true master "G1d (( n = 1 << 2 )) arithmetic command, push after judged [master]" '(( n = 1 << 2 ))
git push origin master'
expect_false force "G1d2 same command [force=false]" '(( n = 1 << 2 ))
git push origin master'

# G2: 反斜杠转义定界符 <<\EOF，EOF 后直推判真
expect_true master "G2 backslash-escaped delimiter, push after judged [master]" 'cat <<\EOF
text
EOF
git push origin master'

# G3: 解释器写成路径或带包装，正文按命令判定
expect_true master "G3a /bin/bash path body push judged [master]" '/bin/bash <<'"'"'X'"'"'
git push origin master
X'
expect_true master "G3b /bin/sh path body push judged [master]" '/bin/sh <<EOF
git push origin main
EOF'
expect_true master "G3c sudo bash body push judged [master]" 'sudo bash <<'"'"'X'"'"'
git push origin master
X'
expect_true master "G3d env FOO=1 bash body push judged [master]" 'env FOO=1 bash <<'"'"'X'"'"'
git push origin master
X'
expect_true master "G3e command bash body push judged [master]" 'command bash <<'"'"'X'"'"'
git push origin master
X'
expect_true master "G3f exec bash body push judged [master]" 'exec bash <<'"'"'X'"'"'
git push origin master
X'
expect_true force "G3g exec /bin/sh body force push judged [force]" 'exec /bin/sh <<EOF
git push origin feature-x -f
EOF'

# G4: <<- 结束行只忽略制表符——空格缩进的「EOF 行」不是结束行，其后的 push 字样仍是正文（判假）
expect_false master "G4a space-indented EOF-line is not a closing line, body stays inert [master]" 'cat > f <<-EOF
   EOF
git push origin master
	EOF
echo done'
expect_false master "G4b space-indented closing-line lookalike mid-body [master]" 'cat > f <<-EOF
   x
	git push origin master
    EOF
echo done'

# G5: 真制表符结束行之后的直推仍判真（与 G4 对照）
expect_true master "G5 tab-indented real closing line, push after judged [master]" 'cat > f <<-EOF
	x
	EOF
git push origin master'

separator "F. heredoc 正文不当命令（写文件/写正文判假）"

# F1: 写文件正文里的直推字样 + EOF 后普通命令 → 判假
expect_false master "F1 push words inside write-file body stay inert" 'cat > f <<EOF
git push origin master
EOF
echo done'

# F2: PR 正文形态（--body "$(cat <<'EOF' … EOF)"）正文直推字样 → 判假
expect_false master "F2 PR body heredoc form with push words stays inert" 'gh pr create --title t --body "$(cat <<'"'"'EOF'"'"'
git push origin master
EOF
)"'

# F3: <<- 写文件 + 制表符缩进正文 → 判假
expect_false master "F3 <<- write-file tab-indented body stays inert" 'cat > f <<-EOF
		git push origin master
		EOF
echo done'

# F4: 未闭合写文件 heredoc → 正文到末尾判假
expect_false master "F4 unterminated write-file body stays inert" 'cat > f <<EOF
git push origin master'

# F5: 引号定界符写文件正文 → 判假
expect_false master "F5 quoted-delimiter write-file body stays inert" 'cat <<'"'"'EOF'"'"'
git push origin master
EOF'

# F6: 只含定界符前缀的行不结束正文（整行精确匹配）
expect_false master "F6 prefix line does not end heredoc, body stays inert" 'cat > f <<EOF
xxEOF
git push origin master
EOF
echo done'

separator "X. 范围外形态维持现状（判假不判）"

# X1: eval "$(cat <<X …)" 间接形态
expect_false master "X1 eval \$(cat <<X) indirect form stays inert (out of scope)" 'eval "$(cat <<'"'"'X'"'"'
git push origin master
X
)"'

# X2: 经管道交给 bash
expect_false master "X2 pipe-to-bash stays inert (out of scope)" 'echo '"'"'git push origin master'"'"' | bash'

# X3: cat <<X | bash 正文不判（管道形态现状）
expect_false master "X3 cat heredoc piped to bash body stays inert" 'cat <<X | bash
git push origin master
X'

# X4: here-string 维持现状
expect_false master "X4 here-string stays inert" 'bash <<< "git push origin master"'

echo ""
echo "Results: PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}OVERALL: PASS${NC}"
    exit 0
else
    echo -e "${RED}OVERALL: FAIL${NC}"
    exit 1
fi
