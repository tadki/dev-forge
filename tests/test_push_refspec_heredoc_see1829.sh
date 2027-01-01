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

# check_case <label> <command> <expected master:true|false> <expected force:true|false>
check_case() {
    local label="$1" cmd="$2" exp_m="$3" exp_f="$4"
    eval_refspec master "$exp_m" "$label [master=$exp_m]" <<< "$cmd"
    eval_refspec force "$exp_f" "$label [force=$exp_f]" <<< "$cmd"
}

separator "X. SPEC-027 改钉形态（原钉「范围外维持现状判假」，Owner 2026-12-31 23:15 答卡并入后改钉判真）"

# 改钉理由：eval 参数、经管道交给解释器、cat heredoc 接管道给 bash、here-string
# 都属 §SPEC-027 明列「命令行里字面可见、又会被解释器执行的命令文本」，按与直接写同口径判真。
check_case "X1 eval of cat heredoc command text judged [was pinned inert]" 'eval "$(cat <<'"'"'X'"'"'
git push origin master
X
)"' true false
check_case "X1 force eval of cat heredoc force push judged" 'eval "$(cat <<'"'"'X'"'"'
git push -f origin feature
X
)"' false true
check_case "X2 echo pipe to bash judged [was pinned inert]" 'echo '"'"'git push origin master'"'"' | bash' true false
check_case "X2b force text pipe to bash judged" 'echo '"'"'git push -f origin feature'"'"' | bash' false true
check_case "X3 cat heredoc piped to bash judged [was pinned inert]" 'cat <<X | bash
git push origin master
X' true false
check_case "X3b force cat heredoc piped to bash judged" 'cat <<X | bash
git push -f origin feature
X' false true
check_case "X4 here-string to bash judged [was pinned inert]" 'bash <<< "git push origin master"' true false
check_case "X4b force here-string to bash -s judged" 'bash -s <<< "git push -f origin feature"' false true

separator "D2. 第三次退回 D-2 及同类形态扫全（每条均验 master 与 force 两种 kind）"

M_PUSH='git push origin master'
F_PUSH='git push -f origin feature'

# 正例属主模板：同一属主形态分别喂直推主干与强推两种正文，双向钉死 kind 精确归因
check_owner_positive() {
    local label="$1" prefix="$2" op="${3:-<<EOF}" term="${4:-EOF}"
    check_case "$label (M body)" "$prefix $op
$M_PUSH
$term" true false
    check_case "$label (F body)" "$prefix $op
$F_PUSH
$term" false true
}

# 负例属主模板：正文同时含直推主干与强推，两种 kind 均须判假
check_owner_negative() {
    local label="$1" prefix="$2" op="${3:-<<EOF}" term="${4:-EOF}"
    check_case "$label (both push lines inert)" "$prefix $op
$M_PUSH
$F_PUSH
$term" false false
}

# --- D2-A1 点名最小复现与同类：包装词带值旗标（分离值 / = 附着值 / 短旗标附着值 / 短簇） ---
check_owner_positive "D2a sudo -u jerry bash" 'sudo -u jerry bash'
check_owner_positive "D2b env -u HOME bash" 'env -u HOME bash'
check_owner_positive "D2-rel env -S quoted assignment bash" 'env -S "X=1" bash'

sudo_pos_prefixes=(
    'sudo --user jerry bash'
    'sudo --user=jerry bash'
    'sudo -ujerry bash'
    'sudo -iu jerry bash'
    'sudo -iujerry bash'
    'sudo -g dev -D /tmp -C 5 -p "Prompt: " -R / -r role -t type -T 30 -u jerry bash -s'
    'sudo -U other -u jerry --chdir=/tmp --close-from=3 --group=dev --chroot=/ --role=r --type=t --command-timeout=5 bash'
    'sudo -- bash'
    'sudo -u env bash'
    'sudo FOO=bar -u jerry /bin/bash'
    'sudo -u jerry 2>/dev/null bash'
)
for p in "${sudo_pos_prefixes[@]}"; do
    check_owner_positive "sudo value-flag form: $p" "$p"
done

env_pos_prefixes=(
    'env --unset HOME bash'
    'env --unset=HOME bash'
    'env -uHOME bash'
    'env -iu HOME bash'
    'env -iuHOME bash'
    'env -C /tmp -u HOME bash'
    'env --chdir=/tmp --unset=HOME bash'
    'env -S "FOO=1 BAR=2" -u HOME bash -s'
    'env -S "bash -s"'
    'env --split-string="FOO=1 bash"'
    'env -S "X=a;b" bash'
    'env - bash'
    "env -S '-u HOME' bash"
    'env FOO="a b" -u HOME bash'
)
for p in "${env_pos_prefixes[@]}"; do
    check_owner_positive "env value-flag form: $p" "$p"
done

exec_cmd_pos_prefixes=(
    'exec -a custom0 bash'
    'exec -acustom0 bash'
    'exec -cl bash'
    'exec -a bash bash'
    'command -p bash'
    'nohup bash -s'
    'sudo -u jerry env -u HOME command -p exec -a argv0 nohup bash -s'
    'sudo -- env -u HOME bash'
    "'bash'"
    'sudo -u jerry "bash"'
    'env -u HOME eval'
    'env -u HOME source'
    'sudo -u jerry /bin/sh -s'
)
for p in "${exec_cmd_pos_prefixes[@]}"; do
    check_owner_positive "exec/command/chain form: $p" "$p"
done

# --- D2-A2 负例：被消费的值不是命令名、仅查询不执行、D-009 范围外不扩集合 ---
sudo_neg_prefixes=(
    'sudo -u bash'
    'sudo --user bash'
)
for p in "${sudo_neg_prefixes[@]}"; do
    check_owner_negative "sudo flag value is not command: $p" "$p"
done
check_owner_negative "env -u consumes bash as unset var name (no command runs)" 'env -u bash'
check_owner_negative "exec -a consumes bash as argv0, real command is cat" 'exec -a bash cat'
check_owner_negative "sudo -l lists privileges, does not run command" 'sudo -l bash'
check_owner_negative "sudo -v validates timestamp, runs no command" 'sudo -v'
check_owner_negative "sudo -e edits file, does not execute it" 'sudo -e bash'
check_owner_negative "command -v queries path, does not run command" 'command -v bash'
check_owner_negative "command -V queries verbose, does not run command" 'command -V bash'
check_owner_negative "env -S expansion command is echo, bash is its arg" 'env -S "echo hi" bash'
check_owner_negative "env with assignments and redirect only runs no command" 'env FOO=1 > env.txt'

# --- SPEC-026 改钉台账（原钉「D-009 范围外判假」，Owner 2026-12-31 22:51 答卡并入，改钉为判真） ---
# 改钉理由逐条：① /usr/bin/env、/usr/bin/sudo 为路径形式包装词，按 basename 归入
# 同名包装词（旗标表同源）；② time、timeout 属规格原列「sudo、env、command、exec
# 等」的同类包装词，timeout 另带 DURATION 位置参数；③ dash、zsh 属「其它常见
# shell」，与 ksh/mksh/ash/csh/tcsh/fish/rbash 一并列入解释器名集合（见 I 区）。
spec026_accepted_prefixes=(
    '/usr/bin/env bash'
    '/usr/bin/sudo bash'
    'time bash'
    'timeout 10 bash'
    'dash'
    'zsh'
)
for p in "${spec026_accepted_prefixes[@]}"; do
    check_owner_positive "SPEC-026 accepted (was D-009 out-of-scope): $p" "$p"
done

# --- D2-B1 定界符含空格与各类引号/转义写法：真实结束行之后判真、之前内容仍不判 ---
check_delim_form() {
    local label="$1" owner_op="$2" real_end="$3" fake_end="$4"
    check_case "$label after real end (M)" "$owner_op
body
$real_end
$M_PUSH" true false
    check_case "$label after real end (F)" "$owner_op
body
$real_end
$F_PUSH" false true
    check_case "$label before real end stays body (inert for cat)" "$owner_op
$fake_end
  $real_end
$M_PUSH
$F_PUSH
$real_end
echo done" false false
}

check_delim_form 'D2c cat <<"EOF END"' 'cat > f <<"EOF END"' 'EOF END' 'EOF'
check_delim_form "D2d cat <<'EOF END'" "cat > f <<'EOF END'" 'EOF END' 'EOF'
check_delim_form 'rel cat <<- "EOF END"' 'cat > f <<- "EOF END"' $'\tEOF END' 'EOF'
check_delim_form "<<- single-quoted space" "cat > f <<- 'EOF END'" $'\tEOF END' 'EOF'
check_delim_form '<< space before dquote space' 'cat > f << "EOF END"' 'EOF END' 'EOF'
check_delim_form 'dquote delim with ; and space' 'cat > f <<"EOF; END"' 'EOF; END' 'EOF'
check_delim_form 'squote delim with | and space' "cat > f <<'EOF | END'" 'EOF | END' 'EOF'
check_delim_form 'squote delim with & and parens' "cat > f <<'EOF & (END)'" 'EOF & (END)' 'EOF'
check_delim_form 'backslash-escaped space unquoted' 'cat > f <<EOF\ END' 'EOF END' 'EOF'
check_delim_form 'multiple mid-word backslash escapes' 'cat > f <<E\O\F\ E\N\D' 'EOF END' 'EOF'
check_delim_form 'mixed unquoted+dquote' 'cat > f <<E"OF END"' 'EOF END' 'EOF'
check_delim_form 'mixed dquote+unquoted' 'cat > f <<"EOF "END' 'EOF END' 'EOF'
check_delim_form "squote inside dquote with space" "cat > f <<\"EOF 'END\"" "EOF 'END" 'EOF'
check_delim_form 'dquote inside squote with space' "cat > f <<'EOF \"END'" 'EOF "END' 'EOF'
check_delim_form 'escaped dquote inside dquote' 'cat > f <<"E\"OF END"' 'E"OF END' 'EOF'

# --- D2-B2 组合与上下文一致性（引号/注释/heredoc 正文/算术展开/多 heredoc） ---
check_case "D2 combo sudo -u + space delim interpreter body (M)" "sudo -u jerry bash <<\"EOF END\"
$M_PUSH
EOF END" true false
check_case "D2 combo env -S + space delim interpreter body (F)" "env -S \"X=1\" bash <<'EOF END'
$F_PUSH
EOF END" false true

# 解释器属主遇到与定界符前缀同形的假行：假行之后的正文仍交给解释器执行 → 判真
check_case "interpreter body continues past look-alike EOF line" "bash <<\"EOF END\"
EOF
$M_PUSH
EOF END" true false

check_case "two space-delimited heredocs, bodies inert and tail M judged" "cat > a <<\"A B\"
$M_PUSH
A B
cat >> b <<'C D'
$F_PUSH
C D
$M_PUSH" true false
check_case "two space-delimited heredocs, bodies inert and tail F judged" "cat > a <<\"A B\"
$M_PUSH
A B
cat >> b <<'C D'
$F_PUSH
C D
$F_PUSH" false true

check_case "quoted << with flags text not heredoc, push after judged" 'echo "-u jerry <<\"EOF END\""; git push origin master' true false
check_case "comment with sudo -u and << space delim not heredoc" 'echo ok # sudo -u jerry bash <<"EOF END"
git push origin master' true false
check_case "heredoc body containing sudo -u wrapper heredoc syntax stays inert" "cat > doc.sh <<'OUTER END'
sudo -u jerry bash <<EOF
$M_PUSH
EOF
OUTER END
echo done" false false
check_case "heredoc body containing inner space-delimited syntax stays inert" "cat > doc.sh <<'OUTER'
cat <<\"EOF END\"
$M_PUSH
EOF END
OUTER
$M_PUSH" true false
check_case "arithmetic shift plus comment quote then space-delim heredoc" 'echo $((1<<2)) # note " quote
cat <<"EOF END"
git push origin master
EOF END
git push -f origin feature' false true

# --- D2-C 二轮对抗补全（转义元字符/多段混合引号/连续空格/非 ASCII 定界符、缺值旗标） ---
check_delim_form 'escaped pipe unquoted <<EOF\|x' 'cat > f <<EOF\|x' 'EOF|x' 'EOF'
check_delim_form 'escaped dollar unquoted <<\$EOF' 'cat > f <<\$EOF' '$EOF' '$'
check_delim_form 'triple mixed quote delimiter' 'cat > f <<A"B C"'"'"'D E'"'"'F' 'AB CD EF' 'AB'
check_delim_form 'tab after operator before quoted space' $'cat > f <<\t"EOF TAB"' 'EOF TAB' 'EOF'
check_delim_form 'non-ASCII delimiter with space' 'cat > f <<"文档 结束"' '文档 结束' '文档'
check_delim_form 'double space inside delimiter' 'cat > f <<"EOF  END"' 'EOF  END' 'EOF END'

check_owner_positive 'exec -la foo bash (cluster -l then value -a)' 'exec -la foo bash'
check_owner_positive 'exec -lafoo bash (attached value in cluster)' 'exec -lafoo bash'
check_owner_positive 'redirect before wrapper 2>/dev/null sudo -u jerry bash' '2>/dev/null sudo -u jerry bash'
check_owner_positive 'redirect before wrapper < input.txt sudo -u jerry bash' '< input.txt sudo -u jerry bash'
check_owner_positive 'sudo -C3 -D/tmp bash' 'sudo -C3 -D/tmp bash'

check_owner_negative 'sudo -u with missing value before <<EOF' 'sudo -u'
check_owner_negative 'env -S with missing value before <<EOF' 'env -S'

separator "E. 本单第一次退回 R1——解释器正文里的解释器命令行与嵌套 heredoc"

# 正文按命令逐行判定：正文里 bash -c / sh -c 交给解释器的行同样判（与写在 heredoc 外同判）
check_case "R1 bash -c push inside bash heredoc body" 'bash <<EOF
bash -c "git push origin master"
EOF' true false
check_case "R1 sh -c force inside bash heredoc body" 'bash <<EOF
sh -c '"'"'git push -f origin feature'"'"'
EOF' false true
check_case "R1 sudo -u jerry bash -c push inside bash body" 'bash <<EOF
sudo -u jerry bash -c "git push origin master"
EOF' true false
check_case "R1 bash -c with cd inside heredoc body" 'bash <<EOF
bash -c '"'"'cd /tmp && git push origin master'"'"'
EOF' true false
check_case "R1 wrapped interpreter body with bash -c push" 'sudo -u jerry bash <<EOF
bash -c "git push origin master"
EOF' true false
check_case "R1 inner heredoc fed to bash inside bash body" 'bash <<EOF
bash <<X
git push origin master
X
EOF' true false
check_case "R1 inner heredoc force to bash inside bash body" 'bash <<EOF
bash <<X
git push -f origin feature
X
EOF' false true
check_case "R1 inner heredoc to sh containing bash -c push" 'bash <<EOF
sh <<X
bash -c "git push origin master"
X
EOF' true false

# 正文里再套写文件的 heredoc：其中的推送字样是数据，不误拦
check_case "R1 inner data heredoc inside bash body stays inert" 'bash <<EOF
cat <<X
git push origin master
X
echo done
EOF' false false
check_case "R1 inner write-file heredoc inside bash body stays inert" 'bash <<EOF
cat > s.sh <<'"'"'X'"'"'
bash -c "git push origin master"
X
EOF' false false
check_case "R1 push after inner data heredoc at outer end judged" 'bash <<EOF
cat <<X
x
X
echo done
EOF
git push origin master' true false

separator "F. 本单第一次退回 R2——同一运算符行上的多个 heredoc 按声明顺序各认各的正文"

check_case "R2 control: two delimiters harmless bodies then push" 'cat <<A <<C
b1
A
b2
C
git push origin master' true false
check_case "R2 second body push text stays data" 'cat <<A <<C
b1
A
git push origin master
C' false false
check_case "R2 second body force text stays data" 'cat <<A <<C
b1
A
git push -f origin feature
C' false false
check_case "R2 second body heredoc-like line, push after last end" 'cat <<A <<C
b1
A
cat <<Z
C
git push origin master' true false
check_case "R2 second body heredoc-like line, force after last end" 'cat <<A <<C
b1
A
bash <<Z
C
git push -f origin feature' false true
check_case "R2 quoted-space delimiters, heredoc-like second body" 'cat <<"A B" <<"C D"
b1
A B
cat <<Z
C D
git push origin master' true false
check_case "R2 unbalanced single quote in second body, push after" 'cat <<A <<C
b1
A
it'"'"'s
C
git push origin master' true false
check_case "R2 unbalanced double quote in second body, push after" 'cat <<A <<C
b1
A
echo "unclosed
C
git push origin master' true false
check_case "R2 closed inner heredoc inside second body, push after" 'cat <<A <<C
b1
A
cat <<Z
b2
Z
C
git push origin master' true false
check_case "R2 three heredocs, third body push text stays data" 'cat <<A <<C <<D
b1
A
b2
C
git push origin master
D' false false
check_case "R2 three heredocs, third body force text stays data" 'cat <<A <<C <<D
b1
A
b2
C
git push -f origin feature
D' false false
check_case "R2 three heredocs, real push after last body" 'cat <<A <<C <<D
b1
A
b2
C
b3
D
git push origin master' true false
check_case "R2 three heredocs, real force after last body" 'cat <<A <<C <<D
b1
A
b2
C
b3
D
git push -f origin feature' false true
# 保守方向（宁可多判真，与真实 shell 只执行最后一个正文不同，已与复核口径对齐并写明）
check_case "R2 bash owner judges both bodies (conservative)" 'bash <<A <<C
git push origin master
A
git push -f origin feature
C' true true
check_case "R2 bash owner judges both bodies reversed (conservative)" 'bash <<A <<C
git push -f origin feature
A
git push origin master
C' true true
check_case "R2 pipeline per-operator owner: bash body push judged" 'cat <<A | bash <<C
x
A
git push origin master
C' true false
check_case "R2 pipeline per-operator owner: cat body push inert" 'cat <<A | bash <<C
git push origin master
A
echo hi
C' false false
check_case "R2 fd-numbered heredocs, second body inert" 'cat 3<<A 4<<C
b1
A
git push origin master
C' false false
check_case "R2 operator after redirect target, second body inert" 'cat > out <<A <<C
b1
A
git push origin master
C' false false
check_case "R2 first body ends with prefix line, second body inert" 'cat <<A <<C
AA
A
git push origin master
C' false false
check_case "R2 second body data then later real push" 'cat <<A <<C
b1
A
b2
C
echo done
git push origin master' true false
# 分号分隔的两个 cat：正文按声明顺序分配，最后一个正文吞掉推送行后不判（真实 bash 对照一致）
check_case "R2 semicolon-separated cats, push swallowed by second body" 'cat <<"EOF END"; cat <<X
body
X
EOF END
git push origin master' false false
check_case "R2 bash three heredocs all judged (conservative)" 'bash <<A <<B <<C
git push origin master
A
git push -f origin feature
B
git push origin master
C' true true
check_case "R2 mixed bare and quoted ops, second body inert" 'cat <<A <<"B C"
b1
A
git push origin master
B C' false false

separator "G. 本单第一次退回 R3——ANSI-C 与 locale 引号定界符（含空格）"

check_case "R3 ANSI-C quoted delimiter with space, push after end" 'cat <<$'"'"'EOF END'"'"'
body
EOF END
git push origin master' true false
check_case "R3 ANSI-C quoted delimiter with space, force after end" 'cat <<$'"'"'EOF END'"'"'
body
EOF END
git push -f origin feature' false true
check_case "R3 ANSI-C delimiter, lookalike line before real end stays body" 'cat <<$'"'"'EOF END'"'"'
EOF
  EOF END
git push origin master
git push -f origin feature
EOF END
echo done' false false
check_case "R3 locale quoted delimiter with space" 'cat <<$"EOF END"
body
EOF END
git push origin master' true false
check_case "R3 dash plus ANSI-C delimiter with tab end" 'cat <<-$'"'"'EOF END'"'"'
body
	EOF END
git push origin master' true false

separator "H. 目标4——三摆法对照（直接写 / 包进解释器 heredoc / 包进写文件 heredoc）"

check_case "arrange direct master push judged" 'git push origin master' true false
check_case "arrange bash-wrapped master push judged" 'bash <<'"'"'EOF'"'"'
git push origin master
EOF' true false
check_case "arrange cat-wrapped master push stays inert" 'cat <<'"'"'EOF'"'"'
git push origin master
EOF' false false
check_case "arrange direct force push judged" 'git push -f origin feature' false true
check_case "arrange bash-wrapped force push judged" 'bash <<'"'"'EOF'"'"'
git push -f origin feature
EOF' false true
check_case "arrange cat-wrapped force push stays inert" 'cat <<'"'"'EOF'"'"'
git push -f origin feature
EOF' false false
check_case "arrange direct harmless shared push stays inert" 'git push origin "HEAD:refs/heads/shared/SEE-1829"' false false
check_case "arrange bash-wrapped harmless shared push stays inert" 'bash <<'"'"'EOF'"'"'
git push origin "HEAD:refs/heads/shared/SEE-1829"
EOF' false false
check_case "arrange cat-wrapped harmless shared push stays inert" 'cat <<'"'"'EOF'"'"'
git push origin "HEAD:refs/heads/shared/SEE-1829"
EOF' false false

separator "I. SPEC-026——路径包装词、新增包装词带旗标参数、保留字与取反前缀、其它常见 shell"

# 路径形式包装词（basename 归入同名包装词，旗标表同源）与新增包装词（各带旗标与参数值）
spec026_wrapper_pos_prefixes=(
    '/usr/bin/sudo -u jerry bash'
    '/usr/bin/env bash'
    '/usr/bin/nohup bash'
    '/usr/bin/timeout 10 bash'
    'time bash'
    'time -p bash'
    'timeout 10 bash'
    'timeout -k 5 10 bash'
    'timeout --signal=KILL 10 bash'
    'setsid bash'
    'setsid -f bash'
    'setsid -w bash'
    'nice bash'
    'nice -n 5 bash'
    'nice --adjustment=5 bash'
    'stdbuf -oL bash'
    'stdbuf -o L bash'
    'stdbuf --output=L bash'
)
for p in "${spec026_wrapper_pos_prefixes[@]}"; do
    check_owner_positive "SPEC-026 wrapper form: $p" "$p"
done

# 保留字与取反前缀（复合命令最后一个分段上的保留字不挡住后面的解释器）
spec026_reserved_pos_prefixes=(
    'if bash'
    'if true; then bash'
    'elif bash'
    'else bash'
    'while false; do bash'
    'until bash'
    'for x in a; do bash'
    '! bash'
    '! sudo -u jerry bash'
)
for p in "${spec026_reserved_pos_prefixes[@]}"; do
    check_owner_positive "SPEC-026 reserved prefix: $p" "$p"
done

# 其它常见 shell（解释器名集合按 SPEC-026 列全钉住；本机装有 dash 与 rbash，
# zsh/ksh/mksh/ash/csh/tcsh/fish 本机未安装，按规格文字钉住判定行为）
spec026_shell_pos_prefixes=(
    'dash'
    'zsh'
    'ksh'
    'mksh'
    'ash'
    'csh'
    'tcsh'
    'fish'
    'rbash'
    '/bin/dash'
    '/usr/bin/zsh'
)
for p in "${spec026_shell_pos_prefixes[@]}"; do
    check_owner_positive "SPEC-026 shell name: $p" "$p"
done

# 负例锚点（SPEC-026 不回退项）：只查询不执行、带值旗标的参数值不是命令名、
# 解释器不是属主命令名
check_owner_negative "SPEC-026 negative anchor: sudo -u jerry echo -n bash" 'sudo -u jerry echo -n bash'
check_owner_negative "SPEC-026 negative anchor: env -u NAME cat" 'env -u NAME cat'
check_owner_negative "SPEC-026 negative anchor: sudo -u jerry /bin/echo -n bash" 'sudo -u jerry /bin/echo -n bash'

separator "J. 第二次退回目标6——清单之外的包装词通用规则与路径 time 带值旗标"

check_owner_positive "target6 /usr/bin/time -o out.txt bash" '/usr/bin/time -o out.txt bash'
check_owner_positive "target6 /usr/bin/time -f %e bash" '/usr/bin/time -f "%e" bash'
check_owner_positive "target6 /usr/bin/time -a -o out.txt bash" '/usr/bin/time -a -o out.txt bash'
check_owner_positive "target6 flock ./lock bash" 'flock ./lock bash'
check_owner_positive "target6 flock -w 5 ./lock bash" 'flock -w 5 ./lock bash'
check_owner_positive "target6 unshare bash" 'unshare bash'
check_owner_positive "target6 taskset -c 0 bash" 'taskset -c 0 bash'
check_owner_positive "target6 ionice -c 3 bash" 'ionice -c 3 bash'
check_owner_positive "target6 chroot /mnt bash" 'chroot /mnt bash'
check_owner_positive "target6 runuser -u jerry -- bash" 'runuser -u jerry -- bash'
check_owner_positive "target6 doas -u jerry bash" 'doas -u jerry bash'
check_owner_positive "target6 busybox sh" 'busybox sh'
check_owner_positive "target6 su jerry -s /bin/bash" 'su jerry -s /bin/bash'
# 同类包装词再扫全：timeout/nice/stdbuf 等组合链 + 其它清单外包装词旗标
check_owner_positive "target6 chain flock timeout nice stdbuf bash" 'flock ./lock timeout 10 nice -n 5 stdbuf -oL bash'
check_owner_positive "target6 /usr/bin/flock path form" '/usr/bin/flock -w 2 ./lock bash'

# 负例锚点不回退（非包装词的普通命令即使后面有 bash 词也不判）
check_owner_negative "target6 negative: grep bash is not wrapper" 'grep bash'
check_owner_negative "target6 negative: cat -n bash is not wrapper" 'cat -n bash'
check_owner_negative "target6 negative: echo bash is not wrapper" 'echo bash'
check_owner_negative "target6 negative: bare keyword time -o is not a flag" 'time -o x bash'
check_owner_negative "target6 negative: timeout -k 5 bash has no command" 'timeout -k 5 bash'
check_owner_negative "target6 negative: chroot /mnt cat body is data" 'chroot /mnt cat'

separator "K. 并入目标7——SPEC-027 七类命令文本形态与组合、正文内出现"

# K1 解释器命令串（带旗标与套娃）
check_case "K1 bash -lc push" 'bash -lc "git push origin master"' true false
check_case "K1b bash -ec force" "bash -ec 'git push -f origin feature'" false true
check_case "K1c bash -o pipefail -c push" 'bash -o pipefail -c "git push origin master"' true false
check_case "K1d dash -c push" 'dash -c "git push origin master"' true false
check_case "K1e nested bash -c twice" 'bash -c '"'"'bash -c "git push origin master"'"'"'' true false
check_case "K1f nested bash -c twice force" 'bash -c '"'"'bash -c "git push -f origin feature"'"'"'' false true
check_case "K1g xargs bash -c" 'xargs bash -c "git push origin master" </dev/null' true false
check_case "K1h find -exec bash -c" 'find . -maxdepth 0 -exec bash -c "git push origin master" \;' true false

# K2 eval 参数（单双引号、多参数拼接、命令替换包 heredoc）
check_case "K2 eval double quoted" 'eval "git push origin master"' true false
check_case "K2 eval single quoted force" "eval 'git push -f origin feature'" false true
check_case "K2 eval multi-arg joined" 'eval "git push" " origin master"' true false
check_case "K2 eval of cat heredoc push" 'eval "$(cat <<'"'"'X'"'"'
git push origin master
X
)"' true false
check_case "K2 eval of cat heredoc force" 'eval "$(cat <<'"'"'X'"'"'
git push -f origin feature
X
)"' false true
check_case "K2 bash -c of cat heredoc push" 'bash -c "$(cat <<'"'"'X'"'"'
git push origin master
X
)"' true false

# K3 管道右侧是解释器（含包装）：heredoc / echo / printf / 进程替换
check_case "K3 cat heredoc piped to bash force" 'cat <<EOF | bash
git push -f origin feature
EOF' false true
check_case "K3 tee heredoc piped to bash" 'tee f <<EOF | bash
git push origin master
EOF' true false
check_case "K3 cat heredoc piped to sudo bash" 'cat <<EOF | sudo -u jerry bash
git push origin master
EOF' true false
check_case "K3 printf piped to bash" 'printf '"'"'%s\n'"'"' '"'"'git push origin master'"'"' | bash' true false
check_case "K3 printf force piped to bash" 'printf '"'"'%s\n'"'"' '"'"'git push -f origin feature'"'"' | bash' false true

# K4 here-string
check_case "K4 dash here-string" "dash <<< 'git push origin master'" true false

# K5 命令替换与反引号
check_case 'K5 x=subst push' 'x=$(git push origin master)' true false
check_case 'K5 x=subst force' 'x=$(git push -f origin feature)' false true
check_case 'K5 x=quoted-subst push' 'x="$(git push origin master)"' true false
check_case 'K5 subshell inside substitution' '$( (git push origin master) )' true false
check_case 'K5 push inside --title arg' 'gh pr create --title "$(git push origin master)"' true false
check_case 'K5 backticks force' 'echo `git push -f origin feature`' false true
check_case 'K5 backticks master' 'echo `git push origin master`' true false

# K6 进程替换
check_case "K6 process sub piped to bash" 'cat <(printf '"'"'git push origin master\n'"'"') | bash' true false
check_case "K6 bash reads process sub force" 'bash <(printf '"'"'git push -f origin feature\n'"'"')' false true
check_case "K6 process sub plain push after" 'cat <(printf "hi\n") >/dev/null
git push origin master' true false

# K7 以上形态出现在解释器 heredoc 正文里
check_case "K7 eval in bash body" 'bash <<EOF
eval "git push origin master"
EOF' true false
check_case "K7 pipe to bash in bash body" 'bash <<EOF
echo '"'"'git push -f origin feature'"'"' | bash
EOF' false true
check_case "K7 here-string in bash body" 'bash <<EOF
bash <<< '"'"'git push origin master'"'"'
EOF' true false
check_case "K7 substitution in bash body" 'bash <<EOF
x=$(git push -f origin feature)
EOF' false true

# K8 文本不被执行 / 豁免 / 范围外的写法仍判假
check_case 'K8 PR body push words inside cat heredoc stays inert' 'gh pr create --body "$(cat <<'"'"'X'"'"'
git push origin master
X
)"' false false
check_case 'K8 PR body literal note push text stays inert' 'gh pr create --body "$(cat <<'"'"'X'"'"'
note: git push origin master
X
)"' false false
check_case 'K8 substitution of pure text inert' 'x=$(echo hello)' false false
check_case 'K8 substitution pure text arg inert' 'gh pr create --title "$(echo hi)"' false false
check_case 'K8 command string writing file only stays inert' 'bash -c "cat > s.sh"' false false
check_case 'K8 command string containing only cat heredoc' 'bash -c "cat <<EOF
git push origin master
EOF
"' false false
check_case 'K8 eval of variable text not visible stays inert' 'eval "$X"' false false
check_case 'K8 bash -c variable text stays inert' 'bash -c "$X"' false false
check_case 'K8 curl pipe to bash network text stays inert' 'curl -s https://example.invalid/x | bash' false false
check_case 'K8 python -c not a shell interpreter' 'python3 -c "print(1)"' false false
check_case 'K8 delete push inside command string exempt' 'bash -c "git push origin --delete master"' false false
check_case 'K8 ordinary branch push inside eval exempt' 'eval "git push origin feature"' false false
check_case 'K8 arithmetic $((1<<2)) is not substitution' 'echo $((1<<2))' false false

separator "L. 目标8——五摆法对照（直接写 / bash -c / eval / 命令替换 / 管道或 heredoc 喂给解释器）"

check_five_explicit() {
    local label="$1" cmd="$2" exp_m="$3" exp_f="$4" q
    q="${cmd//\"/\\\"}"
    check_case "$label direct" "$cmd" "$exp_m" "$exp_f"
    check_case "$label bash -c" "bash -c \"$q\"" "$exp_m" "$exp_f"
    check_case "$label eval" "eval \"$q\"" "$exp_m" "$exp_f"
    check_case "$label subst" "x=\"\$($cmd)\"" "$exp_m" "$exp_f"
    check_case "$label pipe" "printf '%s\n' '$cmd' | bash" "$exp_m" "$exp_f"
    check_case "$label heredoc to bash" "bash <<'EOF'
$cmd
EOF" "$exp_m" "$exp_f"
}
check_five_explicit 'five master push' 'git push origin master' true false
check_five_explicit 'five force push' 'git push -f origin feature' false true
check_five_explicit 'five harmless shared push' 'git push origin "HEAD:refs/heads/shared/SEE-1829"' false false

separator "M. 第三次退回窄修（Owner 命令本单内修到好）——目标9 解释器名同集合与目标10 -c 旗标语义"

# 目标9：heredoc 正文解释器名与 -c 命令串解释器名用同一套 HEREDOC_READERS 集合
shell_dash_c_names=(
    'fish' 'csh' 'tcsh' 'bash' 'sh' 'dash' 'zsh' 'ksh' 'mksh' 'ash' 'rbash'
)
for sh_name in "${shell_dash_c_names[@]}"; do
    check_case "target9 ${sh_name} -c master judged" "${sh_name} -c \"git push origin master\"" true false
    check_case "target9 ${sh_name} -c force judged" "${sh_name} -c 'git push -f origin feature'" false true
done
# heredoc 正文与 -c 一致性对照：同一 shell 两种喂法都判真（fish/csh/tcsh）
for sh_name in fish csh tcsh; do
    check_case "target9 consistency ${sh_name} heredoc vs -c master" "${sh_name} <<EOF
git push origin master
EOF" true false
done
check_case 'target9 fish -c harmless feature stays inert' 'fish -c "git push origin feature"' false false
check_case 'target9 csh -c harmless feature stays inert' 'csh -c "git push origin feature"' false false

# 目标10：-c 前其它短旗标、短旗标簇、长旗标、带值旗分离/附着写法全部按 bash 旗标语义跳过
dash_c_flag_prefixes=(
    'bash --norc -c'
    'bash --norc --noprofile -c'
    'bash --noprofile -c'
    'bash -e -c'
    'bash -u -c'
    'bash -euxo pipefail -c'
    'bash -eu -c'
    'bash -O extglob -c'
    'bash --rcfile /dev/null -c'
    'bash -euo pipefail -c'
    'bash -eOpipefail -c'
    'bash -Oextglob -c'
    'bash -eOextglob -c'
    'bash --rcfile=/dev/null -c'
    'sh --noprofile -c'
    'dash -e -c'
)
for p in "${dash_c_flag_prefixes[@]}"; do
    check_case "target10 ${p} master" "${p} \"git push origin master\"" true false
    check_case "target10 ${p} force" "${p} \"git push -f origin feature\"" false true
done
# -c 与引号直接相连附着写法（真 bash 5.2 报 invalid option，按宁可多判真保守判真并写明）
check_case 'repin: attached -c dq word rejected by real bash [was conservative true]' "bash -c\"git push origin master\"" false false
check_case 'repin: attached -c sq word force rejected [was conservative true]' "bash -c'git push -f origin feature'" false false
check_case 'repin: attached -ec dq word rejected by real bash' "bash -ec\"git push origin master\"" false false

# 负例锚点：-- 之后 -c 是位置参数脚本名；无害分支；封闭 19 种名单外的包装词判假（SPEC-026 已改正为封闭名单）
check_case 'target10 negative: bash -- -c is positional script name' 'bash -- -c "git push origin master"' false false
check_case 'target10 negative: sh -- -c is positional script name' 'sh -- -c "git push origin master"' false false
check_case 'target10 negative: bash -- -c force is script name' 'bash -- -c "git push -f origin feature"' false false
check_case 'target10 negative: --norc -c harmless feature' 'bash --norc -c "git push origin feature"' false false
check_owner_negative 'target10 closed-list outside: prlimit --nofile=100 bash (disclosed inert)' 'prlimit --nofile=100 bash'
check_owner_negative 'target10 closed-list outside: chrt -o 0 bash (disclosed inert)' 'chrt -o 0 bash'

separator "O. 第五次退回窄修（目标14/15）——已见 c 后遇 --、单独 -、单独 + 的命令串定位"

# 目标14①：已见 c 后遇 --，其后第一个词是命令串（不论形似），其后都是位置参数
dash_c_dd_prefixes=(
    'bash -c --'
    'bash -ce --'
    'bash -lc --'
    'bash --norc -c --'
    'bash +c --'
    'bash -eu -o pipefail -c --'
    'bash -c -e --'
    'dash -c --'
)
for p in "${dash_c_dd_prefixes[@]}"; do
    check_case "target14 dd ${p} master" "${p} \"git push origin master\"" true false
    check_case "target14 dd ${p} force" "${p} \"git push -f origin feature\"" false true
done
# 命令串后带位置参数（arg0）不改变判定
check_case 'target14 dd with positional master' 'bash -c -- "git push origin master" arg0' true false
check_case 'target14 dd with positional force' 'bash -c -- "git push -f origin feature" arg0' false true

# 目标14②：已见 c 后遇单独 -，只跳过这一个，紧随的词是命令串
dash_c_dash_prefixes=(
    'bash -c'
    'bash -ce'
    'bash -c -e'
)
for p in "${dash_c_dash_prefixes[@]}"; do
    check_case "target14 dash ${p} master" "${p} - \"git push origin master\"" true false
    check_case "target14 dash ${p} force" "${p} - \"git push -f origin feature\"" false true
done
check_case 'target14 dash with positional master' 'bash -c - "git push origin master" arg0' true false
check_case 'target14 dash with positional force' 'bash -c - "git push -f origin feature" arg0' false true

# 目标14③：单独 + 跳过，选项扫描继续（c 前后都一样）
dash_c_plus_prefixes=(
    'bash -c +'
    'bash +c +'
    'bash -c + -'
    'bash -c + +'
    'bash -c + -e'
    'bash -c -e +'
    'bash + -c'
    'bash + +c'
)
for p in "${dash_c_plus_prefixes[@]}"; do
    check_case "target14 plus ${p} master" "${p} \"git push origin master\"" true false
    check_case "target14 plus ${p} force" "${p} \"git push -f origin feature\"" false true
done
check_case 'target14 plus with positional master' 'bash -c + "git push origin master" arg0' true false
check_case 'target14 plus with positional force' 'bash -c + "git push -f origin feature" arg0' false true

# 目标14④ 与 不执行负例（必须保持不判，两种 kind 均假）
# 目标14 不执行负例（命令串形式，由 findShellDashCArg 处理）
check_case 'target14 neg: bash -- -c M (script ENOENT)' 'bash -- -c "git push origin master"' false false
check_case 'target14 neg: bash --norc -- -c M (script ENOENT)' 'bash --norc -- -c "git push origin master"' false false
check_case 'target14 neg: -c -- then -e as cmd' 'bash -c -- -e "git push origin master"' false false
check_case 'target14 neg: -c -- then -- as cmd' 'bash -c -- -- "git push origin master"' false false
check_case 'target14 neg: -c -- then bare dash as cmd' 'bash -c -- - "git push origin master"' false false
check_case 'target14 neg: -c -- then plus as cmd' 'bash -c -- + "git push origin master"' false false
check_case 'target14 neg: -c -- dash dash as cmd' 'bash -c -- - - "git push origin master"' false false
check_case 'target14 neg: -c dash dash as cmd' 'bash -c - - "git push origin master"' false false
check_case 'target14 neg: -c dash plus as cmd' 'bash -c - + "git push origin master"' false false
check_case 'target14 neg: -c dash -e as cmd' 'bash -c - -e "git push origin master"' false false
check_case 'target14 neg: -c -e dash -e as cmd' 'bash -c -e - -e "git push origin master"' false false
check_case 'target14 neg: -c -e dash dash as cmd' 'bash -c -e - - "git push origin master"' false false
check_case 'target14 neg: empty command string' 'bash -c "" "git push origin master"' false false
check_case 'target14 neg: bash - -c M (script -c ENOENT)' 'bash - -c "git push origin master"' false false
check_case 'target14 neg: bash -e - -c M (script -c ENOENT)' 'bash -e - -c "git push origin master"' false false
check_case 'target14 neg: bash + -c heredoc rc=2' 'bash + -c <<EOF
git push origin master
EOF' false false
check_case 'target14 neg: bash + +c heredoc rc=2' 'bash + +c <<EOF
git push origin master
EOF' false false
# bash - 单独作为首个参数：读 stdin（heredoc body 即脚本）→ 正文执行 → 判真
check_owner_positive 'target14 bare dash first: bash - reads stdin heredoc' 'bash -'


separator "N. 第四次退回窄修（目标12/13）——-c 按真实 bash 语义：簇内 c 位置无关、加号形式、ANSI-C 与本地化引号命令串"

# 目标12①：簇内 c 不在最后（c 后面的字母仍是旗标，命令串取第一个非选项参数）
dash_c_cluster_prefixes=(
    'bash -ce'
    'bash -cu'
    'bash -cx'
    'bash -cl'
    'bash -cue'
    'bash -cel'
    'sh -ce'
    'dash -ce'
)
for p in "${dash_c_cluster_prefixes[@]}"; do
    check_case "target12 cluster ${p} master" "${p} \"git push origin master\"" true false
    check_case "target12 cluster ${p} force" "${p} \"git push -f origin feature\"" false true
done
check_case 'target12 -co pipefail -c master' 'bash -co pipefail -c "git push origin master"' true false
check_case 'target12 -ceo pipefail -c force' 'bash -ceo pipefail -c "git push -f origin feature"' false true
check_case 'target12 -cxo pipefail -ceu master' 'bash -cxo pipefail -ceu "git push origin master"' true false
check_case 'target12 -c then -e master' 'bash -c -e "git push origin master"' true false
check_case 'target12 -c then -eu force' 'bash -c -eu "git push -f origin feature"' false true
check_case 'target12 sh -c then -eu master' 'sh -c -eu "git push origin master"' true false

# 目标12②：加号形式（bash/sh/dash 均执行）
plus_forms=(
    'bash +c'
    'bash +e -c'
    'bash -e +c'
    'bash -c +e'
    'bash +O extglob -c'
    'bash +o pipefail -c'
    'bash +eu -c'
    'bash --norc +c'
    'sh +c'
    'dash +c'
    'bash -ec +e'
    'bash +euxo pipefail -c'
)
for p in "${plus_forms[@]}"; do
    check_case "target12 plus ${p} master" "${p} \"git push origin master\"" true false
    check_case "target12 plus ${p} force" "${p} \"git push -f origin feature\"" false true
done

# 目标12③：命令串用 ANSI-C 引号与本地化引号（-c、eval、here-string、echo/printf 管道）
check_case 'target12 -c ANSI-C quoting master' "bash -c \$'git push origin master'" true false
check_case 'target12 -c ANSI-C quoting force' "bash -c \$'git push -f origin feature'" false true
check_case 'target12 -c locale quoting master' 'bash -c $"git push origin master"' true false
check_case 'target12 -c locale quoting force' 'bash -c $"git push -f origin feature"' false true
check_case 'target12 eval ANSI-C quoting' "eval \$'git push origin master'" true false
check_case 'target12 eval locale quoting force' "eval \$'git push -f origin feature'" false true
check_case 'target12 here-string ANSI-C quoting' "bash <<< \$'git push origin master'" true false
check_case 'target12 here-string locale quoting force' 'bash <<< $"git push -f origin feature"' false true
check_case 'target12 echo ANSI-C piped to bash' "echo \$'git push origin master' | bash" true false
check_case 'target12 printf percent-s ANSI-C piped to bash force' "printf %s \$'git push -f origin feature' | bash" false true

# 不回退负例：-- 与位置参数里的 -c 是文件名；无害分支
check_case 'target12 negative: bash -- -c is file name' 'bash -- -c "git push origin master"' false false
check_case 'target12 negative: bash script.sh -c is positional' 'bash script.sh -c "git push origin master"' false false
check_case 'target12 negative: sh -- -c force is file name' 'sh -- -c "git push -f origin feature"' false false
check_case 'target12 negative: bash --norc -c harmless feature' 'bash --norc -c "git push origin feature"' false false

# 保守多判真保留：bash 实测报错的附着写法维持判真（已在上轮写明）
check_case 'target12 keep conservative: -opipefail attached' 'bash -opipefail -c "git push origin master"' true false
check_case 'target12 keep conservative: -Oextglob attached' 'bash -Oextglob -c "git push origin master"' true false
check_case 'target12 keep conservative: --rcfile=dev-null equal form' 'bash --rcfile=/dev/null -c "git push origin master"' true false

# 改钉（Owner 2027-01-01 复核改错、按真实 bash 5.2 语义改钉为判假）：-c 不接受附着命令串，
# 附着的引号内容按旗标字符解析报错不执行（原「保守判真」两条系 Leader 上轮自查提示带偏）。
check_case 'repin per corrected spec: attached -c dq word rejected by bash' 'bash -c"git push origin master"' false false
check_case 'repin per corrected spec: attached -c sq word force rejected' "bash -c'git push -f origin feature'" false false



# --- 第八次退回 目标20–23：包装词带值旗标/位置参数（A 类）、包装词自身读 stdin（B 类）、包装词自身 -c（C 类）与查询类选项 ---

# A 类正例：heredoc 正文（每种前缀钉 M 与 F 两种正文）
check_owner_positive 'T20 A taskset mask 03 positional before bash' 'taskset 03 bash'
check_owner_positive 'T20 A taskset mask 0x1 positional before bash' 'taskset 0x1 bash'
check_owner_positive 'T20 A /usr/bin/taskset mask positional before bash' '/usr/bin/taskset 03 bash'
check_owner_positive 'T20 A taskset -c list still positional before bash' 'taskset -c 0-3 bash'
check_owner_positive 'T20 A taskset --cpu-list list positional before bash' 'taskset --cpu-list 0-3 bash'
check_owner_positive 'T20 A flock -w value before lock file' 'flock -w 5 /tmp/lk bash'
check_owner_positive 'T20 A flock --timeout value before lock file' 'flock --timeout 5 /tmp/lk bash'
check_owner_positive 'T20 A flock -E value before lock file' 'flock -E 1 /tmp/lk bash'
check_owner_positive 'T20 A flock --conflict-exit-code value before lock file' 'flock --conflict-exit-code 1 /tmp/lk bash'
check_owner_positive 'T20 A runuser legacy positional user before bash' 'runuser jerry bash'
check_owner_positive 'T20 A runuser -l legacy positional user' 'runuser -l jerry bash'
check_owner_positive 'T20 A runuser -m legacy positional user' 'runuser -m jerry bash'
check_owner_positive 'T20 A runuser -w value then positional user' 'runuser -w X jerry bash'
check_owner_positive 'T20 A runuser --whitelist-environment value then user' 'runuser --whitelist-environment X jerry bash'
check_owner_positive 'T20 A runuser -u user form with -w value' 'runuser -u jerry -w X bash'
check_owner_positive 'T20 A runuser --user= form' 'runuser --user=jerry bash'
check_owner_positive 'T20 A unshare -w value then bash' 'unshare -r -w /tmp bash'
check_owner_positive 'T20 A unshare -R value then bash' 'unshare -R /tmp bash'
check_owner_positive 'T20 A unshare --root=value equal form' 'unshare --root=/tmp bash'
check_owner_positive 'T20 A unshare -S value then bash' 'unshare -S 0 bash'
check_owner_positive 'T20 A unshare -G value then bash' 'unshare -G 0 bash'
check_owner_positive 'T20 A unshare --propagation value then bash' 'unshare --propagation private bash'
check_owner_positive 'T20 A unshare -m with --propagation value' 'unshare -m --propagation private bash'
check_owner_positive 'T20 A unshare -m --mount-proc without value' 'unshare -m --mount-proc bash'
check_owner_positive 'T20 A unshare --setgroups value then bash' 'unshare --setgroups allow bash'
check_owner_positive 'T20 A unshare --map-user value then bash' 'unshare --map-user 1 bash'
check_owner_positive 'T20 A unshare --map-group value then bash' 'unshare --map-group 1 bash'
check_owner_positive 'T20 A unshare --map-users value then bash' 'unshare --map-users 1:2:3 bash'
check_owner_positive 'T20 A unshare --map-groups value then bash' 'unshare --map-groups 1:2:3 bash'
check_owner_positive 'T20 A unshare --monotonic value then bash' 'unshare --monotonic 5 bash'
check_owner_positive 'T20 A unshare --boottime value then bash' 'unshare --boottime 5 bash'
check_owner_positive 'T20 A su -g value then bash' 'su -g jerry bash'
check_owner_positive 'T20 A su -G value then bash' 'su -G jerry bash'
check_owner_positive 'T20 A su -w value then bash' 'su -w X bash'
check_owner_positive 'T20 A su --whitelist-environment value then bash' 'su --whitelist-environment X bash'

# A 类正例：here-string、管道、-c 命令串
check_case 'T20 A taskset 03 here-string to bash' 'taskset 03 bash <<< "git push origin master"' true false
check_case 'T20 A pipe to taskset 03 bash' "echo 'git push origin master' | taskset 03 bash" true false
check_case 'T20 A pipe force to taskset 03 bash' "echo 'git push -f origin feature' | taskset 0x1 bash" false true
check_case 'T20 A taskset 03 bash -c command string' 'taskset 03 bash -c "git push origin master"' true false
check_case 'T20 A taskset 03 bash -c force command string' 'taskset 03 bash -c "git push -f origin feature"' false true
check_case 'T20 A flock -w 5 lock bash -c command string' 'flock -w 5 /tmp/lk bash -c "git push origin master"' true false
check_case 'T20 A unshare -r -w /tmp bash -c command string' 'unshare -r -w /tmp bash -c "git push origin master"' true false

# A 类不执行负例：taskset -p/--pid 对已有进程操作
check_owner_negative 'T20 A negative taskset -p pid no exec' 'taskset -p 1234'
check_owner_negative 'T20 A negative taskset --pid pid no exec' 'taskset --pid 1234'
check_case 'T20 A negative taskset -pc cluster no exec' 'taskset -pc 0-3 1234 <<EOF
git push origin master
EOF' false false

# B 类正例：包装词不带命令自己起 shell 读 stdin —— heredoc（M/F）
check_owner_positive 'T21 B sudo bare reads stdin' 'sudo'
check_owner_positive 'T21 B sudo -i reads stdin' 'sudo -i'
check_owner_positive 'T21 B sudo -s reads stdin' 'sudo -s'
check_owner_positive 'T21 B sudo -u user reads stdin' 'sudo -u jerry'
check_owner_positive 'T21 B sudo -u user -i reads stdin' 'sudo -u jerry -i'
check_owner_positive 'T21 B sudo -n reads stdin' 'sudo -n'
check_owner_positive 'T21 B su bare reads stdin' 'su'
check_owner_positive 'T21 B su - reads stdin' 'su -'
check_owner_positive 'T21 B su -l reads stdin' 'su -l'
check_owner_positive 'T21 B su user reads stdin' 'su jerry'
check_owner_positive 'T21 B su - user reads stdin' 'su - jerry'
check_owner_positive 'T21 B su -l user reads stdin' 'su -l jerry'
check_owner_positive 'T21 B su -m user reads stdin' 'su -m jerry'
check_owner_positive 'T21 B su -p user reads stdin' 'su -p jerry'
check_owner_positive 'T21 B su -s shell user reads stdin' 'su -s /bin/bash jerry'
check_owner_positive 'T21 B runuser bare reads stdin' 'runuser'
check_owner_positive 'T21 B runuser -l user reads stdin' 'runuser -l jerry'
check_owner_positive 'T21 B runuser user reads stdin' 'runuser jerry'
check_owner_positive 'T21 B runuser -m user reads stdin' 'runuser -m jerry'
check_owner_positive 'T21 B runuser -u user reads stdin' 'runuser -u jerry'
check_owner_positive 'T21 B runuser -u user -l reads stdin' 'runuser -u jerry -l'
check_owner_positive 'T21 B chroot newroot reads stdin' 'chroot /mnt'
check_owner_positive 'T21 B chroot --skip-chdir newroot reads stdin' 'chroot --skip-chdir /mnt'
check_owner_positive 'T21 B chroot --userspec value newroot reads stdin' 'chroot --userspec jerry /mnt'
check_owner_positive 'T21 B unshare -r reads stdin' 'unshare -r'
check_owner_positive 'T21 B unshare -r -n reads stdin' 'unshare -r -n'
check_owner_positive 'T21 B unshare bare reads stdin' 'unshare'
check_owner_positive 'T21 B unshare -r --propagation value reads stdin' 'unshare -r --propagation unchanged'

# B 类正例：here-string 与管道文本
check_case 'T21 B sudo here-string' 'sudo <<< "git push origin master"' true false
check_case 'T21 B sudo -i here-string force' 'sudo -i <<< "git push -f origin feature"' false true
check_case 'T21 B su here-string' 'su <<< "git push origin master"' true false
check_case 'T21 B su jerry here-string' 'su jerry <<< "git push origin master"' true false
check_case 'T21 B runuser here-string' 'runuser <<< "git push origin master"' true false
check_case 'T21 B runuser jerry here-string' 'runuser jerry <<< "git push origin master"' true false
check_case 'T21 B chroot /mnt here-string' 'chroot /mnt <<< "git push origin master"' true false
check_case 'T21 B unshare -r here-string' 'unshare -r <<< "git push origin master"' true false
check_case 'T21 B pipe text to sudo' "echo 'git push origin master' | sudo" true false
check_case 'T21 B pipe force text to sudo -i' "echo 'git push -f origin feature' | sudo -i" false true
check_case 'T21 B pipe text to sudo -u user' "echo 'git push origin master' | sudo -u jerry" true false
check_case 'T21 B pipe text to su' "echo 'git push origin master' | su" true false
check_case 'T21 B pipe text to su jerry' "echo 'git push origin master' | su jerry" true false
check_case 'T21 B pipe text to runuser' "echo 'git push origin master' | runuser" true false
check_case 'T21 B pipe text to runuser -l jerry' "echo 'git push origin master' | runuser -l jerry" true false
check_case 'T21 B pipe text to chroot /mnt' "echo 'git push origin master' | chroot /mnt" true false
check_case 'T21 B pipe text to unshare -r' "echo 'git push origin master' | unshare -r" true false

# C 类正例：包装词自身 -c/--command/--session-command 命令串（master 与 force 各钉）
check_case 'T22 C su -c master string' 'su -c "git push origin master"' true false
check_case 'T22 C su -c force string' 'su -c "git push -f origin feature"' false true
check_case 'T22 C su user -c master string' 'su jerry -c "git push origin master"' true false
check_case 'T22 C su user -c force string' 'su jerry -c "git push -f origin feature"' false true
check_case 'T22 C su -l user -c master string' 'su -l jerry -c "git push origin master"' true false
check_case 'T22 C su -s shell user -c master string' 'su -s /bin/bash jerry -c "git push origin master"' true false
check_case 'T22 C su --command master string' 'su --command "git push origin master"' true false
check_case 'T22 C su -m user --command force string' 'su -m jerry --command "git push -f origin feature"' false true
check_case 'T22 C su --session-command master string' 'su --session-command "git push origin master"' true false
check_case "T22 C su --session-command force string" "su --session-command \"git push -f origin feature\"" false true
check_case 'T22 C runuser -u user -c master string' 'runuser -u jerry -c "git push origin master"' true false
check_case 'T22 C runuser -u user -c force string' 'runuser -u jerry -c "git push -f origin feature"' false true
check_case 'T22 C runuser user -c master string' 'runuser jerry -c "git push origin master"' true false
check_case 'T22 C runuser -l user -c force string' 'runuser -l jerry -c "git push -f origin feature"' false true
check_case 'T22 C runuser --session-command master string' 'runuser --session-command "git push origin master"' true false
check_case 'T22 C runuser -u user --session-command master string' 'runuser -u jerry --session-command "git push origin master"' true false
check_case 'T22 C flock lock -c master string' 'flock /tmp/lk -c "git push origin master"' true false
check_case 'T22 C flock lock -c force string' 'flock /tmp/lk -c "git push -f origin feature"' false true
check_case 'T22 C flock -n lock -c master string' 'flock -n /tmp/lk -c "git push origin master"' true false
check_case 'T22 C flock -w 5 lock -c master string' 'flock -w 5 /tmp/lk -c "git push origin master"' true false
check_case 'T22 C flock --timeout 5 lock --command master string' 'flock --timeout 5 /tmp/lk --command "git push origin master"' true false
check_case 'T22 C flock lock --command force string' 'flock /tmp/lk --command "git push -f origin feature"' false true
check_case 'T22 C su -c harmless string negative' 'su -c "echo hi"' false false
check_case 'T22 C flock -c harmless string negative' 'flock /tmp/lk -c "echo hi"' false false

# 目标23 只查询或打印帮助的选项：不执行，保持不判
check_owner_negative 'T23 sudo -K no exec' 'sudo -K'
check_owner_negative 'T23 sudo -l no exec' 'sudo -l'
check_owner_negative 'T23 ionice -p pid query only' 'ionice -p 123'
check_owner_negative 'T23 ionice -P pgid query only' 'ionice -P 123'
check_owner_negative 'T23 ionice -u uid query only' 'ionice -u 1000'
check_owner_negative 'T23 ionice --pid query only' 'ionice --pid 123'
check_owner_negative 'T23 unshare -h help' 'unshare -h'
check_owner_negative 'T23 unshare --help help' 'unshare --help'
check_owner_negative 'T23 unshare -V version' 'unshare -V'
check_owner_negative 'T23 unshare --version version' 'unshare --version'
check_owner_negative 'T23 su -h help' 'su -h'
check_owner_negative 'T23 su --help help' 'su --help'
check_owner_negative 'T23 su -V version' 'su -V'
check_owner_negative 'T23 su --version version' 'su --version'
check_owner_negative 'T23 taskset -p no exec with bash after' 'taskset -p 1234 bash'
check_owner_negative 'T23 taskset --pid no exec with bash after' 'taskset --pid 1234 bash'

# 目标23 sudo -k/--reset-timestamp 带命令仍执行 → 判真
check_owner_positive 'T23 sudo -k with command still executes' 'sudo -k bash'
check_owner_positive 'T23 sudo --reset-timestamp with command still executes' 'sudo --reset-timestamp bash'
check_case 'T23 sudo -k bash -c master string' 'sudo -k bash -c "git push origin master"' true false

# --- 第十次退回 目标24/25/26：命令文本剥引号还原（-c/eval/here-string/管道）与直写命令剥引号比对 ---

# 目标24 正例：九种引号形态 × 四个入口（-c、eval、here-string、echo 管道），master 与 force 各钉
check_case "T24 c mixed dq+sq master" "bash -c \"git push origin \"'master'" true false
check_case "T24 c mixed dq+sq force" "bash -c \"git push -f origin \"'feature'" false true
check_case "T24 c escaped-space master" "bash -c \"git push origin\"\\ master" true false
check_case "T24 c escaped-space force" "bash -c \"git push -f origin\"\\ feature" false true
check_case "T24 c escaped-every master" "bash -c git\\ push\\ origin\\ master" true false
check_case "T24 c escaped-every force" "bash -c git\\ push\\ -f\\ origin\\ feature" false true
check_case "T24 c sq-then-escaped master" "bash -c 'git push'\\ origin\\ master" true false
check_case "T24 c sq-then-escaped force" "bash -c 'git push'\\ -f\\ origin\\ feature" false true
check_case "T24 c concat-no-space master" "bash -c \"git push origin\"master" false false
check_case "T24 c concat-no-space force" "bash -c \"git push -f origin\"feature" false true
check_case "T24 c adjacent-sq master" "bash -c 'git push origin ''master'" true false
check_case "T24 c adjacent-sq force" "bash -c 'git push -f origin ''feature'" false true
check_case "T24 c dq-empty master" "bash -c \"git push origin\"'' master" false false
check_case "T24 c dq-empty force" "bash -c \"git push -f origin\"'' feature" false true
check_case "T24 c ansi-c master" "bash -c \$'git push origin master'" true false
check_case "T24 c ansi-c force" "bash -c \$'git push -f origin feature'" false true
check_case "T24 c locale master" "bash -c \$\"git push origin master\"" true false
check_case "T24 c locale force" "bash -c \$\"git push -f origin feature\"" false true
check_case "T24 eval mixed master" "eval \"git push origin \"'master'" true false
check_case "T24 eval mixed force" "eval \"git push -f origin \"'feature'" false true
check_case "T24 eval escaped-space master" "eval \"git push origin\"\\ master" true false
check_case "T24 eval escaped-space force" "eval \"git push -f origin\"\\ feature" false true
check_case "T24 eval escaped-every master" "eval git\\ push\\ origin\\ master" true false
check_case "T24 eval escaped-every force" "eval git\\ push\\ -f\\ origin\\ feature" false true
check_case "T24 eval ansi-c master" "eval \$'git push origin master'" true false
check_case "T24 eval ansi-c force" "eval \$'git push -f origin feature'" false true
check_case "T24 heredocstr mixed master" "bash <<< \"git push origin \"'master'" true false
check_case "T24 heredocstr mixed force" "bash <<< \"git push -f origin \"'feature'" false true
check_case "T24 heredocstr escaped-space master" "bash <<< \"git push origin\"\\ master" true false
check_case "T24 heredocstr escaped-space force" "bash <<< \"git push -f origin\"\\ feature" false true
check_case "T24 heredocstr escaped-every master" "bash <<< git\\ push\\ origin\\ master" true false
check_case "T24 heredocstr escaped-every force" "bash <<< git\\ push\\ -f\\ origin\\ feature" false true
check_case "T24 heredocstr adjacent-sq master" "bash <<< 'git push origin ''master'" true false
check_case "T24 heredocstr adjacent-sq force" "bash <<< 'git push -f origin ''feature'" false true
check_case "T24 heredocstr ansi-c master" "bash <<< \$'git push origin master'" true false
check_case "T24 heredocstr ansi-c force" "bash <<< \$'git push -f origin feature'" false true
check_case "T24 pipe mixed master" "echo \"git push origin \"'master' | bash" true false
check_case "T24 pipe mixed force" "echo \"git push -f origin \"'feature' | bash" false true
check_case "T24 pipe escaped-space master" "echo \"git push origin\"\\ master | bash" true false
check_case "T24 pipe escaped-space force" "echo \"git push -f origin\"\\ feature | bash" false true
check_case "T24 pipe escaped-every master" "echo git\\ push\\ origin\\ master | bash" true false
check_case "T24 pipe escaped-every force" "echo git\\ push\\ -f\\ origin\\ feature | bash" false true
check_case "T24 pipe sq-then-escaped master" "echo 'git push'\\ origin\\ master | bash" true false
check_case "T24 pipe sq-then-escaped force" "echo 'git push'\\ -f\\ origin\\ feature | bash" false true
check_case "T24 pipe concat-no-space master" "echo \"git push origin\"master | bash" false false
check_case "T24 pipe concat-no-space force" "echo \"git push -f origin\"feature | bash" false true
check_case "T24 pipe dq-empty master" "echo \"git push origin\"'' master | bash" true false
check_case "T24 pipe dq-empty force" "echo \"git push -f origin\"'' feature | bash" false true
check_case "T24 pipe ansi-c master" "echo \$'git push origin master' | bash" true false
check_case "T24 pipe ansi-c force" "echo \$'git push -f origin feature' | bash" false true

# 目标25 正例：直写命令的引号词还原（命令词、旗标、refspec 各形态）
check_case "T25 push quoted master" 'git "push" origin master' true false
check_case "T25 push quoted force" 'git "push" -f origin feature' false true
check_case "T25 git quoted master" '"git" push origin master' true false
check_case "T25 git quoted force" '"git" push -f origin feature' false true
check_case "T25 midword push master" 'git pus""h origin master' true false
check_case "T25 midword push force" 'git pus""h -f origin feature' false true
check_case "T25 midword refspec master" 'git push origin mast"er"' true false
check_case "T25 midword refspec force" 'git push -f origin featur"e"' false true
check_case "T25 every word sq master" "git 'push' 'origin' 'master'" true false
check_case "T25 every word sq force" "git 'push' '-f' 'origin' 'feature'" false true
check_case "T25 ansi-c refspec master" "git push origin \$'master'" true false
check_case "T25 ansi-c refspec force" "git push -f origin \$'feature'" false true
check_case "T25 locale refspec master" 'git push origin $"master"' true false
check_case "T25 locale refspec force" 'git push -f origin $"feature"' false true
check_case "T25 mixed concat refspec master" 'git push origin "mast"er' true false
check_case "T25 mixed concat refspec force" 'git push -f origin "featur"e' false true
check_case "T25 adjacent sq refspec master" "git push origin 'mast''er'" true false
check_case "T25 adjacent sq refspec force" "git push -f origin 'featur''e'" false true
check_case "T25 quoted f flag master-inert force" "git push '-f' origin feature" false true
check_case "T25 quoted f dq force" 'git push "-f" origin feature' false true
check_case "T25 quoted longforce force" "git push '--force' origin feature" false true
check_case "T25 quoted remote refspec force" "git push -f 'origin' 'feature'" false true
check_case "T25 force dq remote refspec" 'git push --force "origin" "feature"' false true
check_case "T25 quoted u flag master" "git push '-u' origin master" true false
check_case "T25 quoted setupstream master" 'git push "--set-upstream" origin master' true false
check_case "T25 u flag sq args master" "git push -u 'origin' 'master'" true false
check_case "T25 setupstream sq args master" "git push --set-upstream 'origin' 'master'" true false

# 目标26 负例：推送字样只是文本，不得因剥引号新增误拦
check_case "T26 echo mixed text" 'echo git "push" origin master' false false
check_case "T26 echo dq text" 'echo "git push origin master"' false false
check_case "T26 echo dq+sq text" "echo \"git push origin\"'master'" false false
check_case "T26 echo dq-escaped text" "echo \"git push origin\"\\ master" false false
check_case "T26 echo escaped-every text" "echo git\\ push\\ origin\\ master" false false
check_case "T26 assignment text" 'x="git push origin master"' false false
check_case "T26 commit message master" 'git commit -m "git push origin master"' false false
check_case "T26 commit message force" 'git commit -m "git push -f origin feature"' false false
check_case "T26 gh pr body" 'gh pr create --body "git push origin master"' false false
check_case "T26 git-push one word" '"git push" origin master' false false
check_case "T26 var command" '$CMD push origin master' false false
check_case "T26 tag message" 'git tag -a "git push origin master"' false false
check_case "T26 grep pattern" 'grep "git push origin master" file.txt' false false
check_case "T26 pipe to grep" 'cat notes.md | grep git' false false

# --- 第十次退回 目标27/28：强推判定不得回退（带强推旗标即判真，与位置参数无关）；zsh/ksh 带 -o 命令串保守判真 ---

# 目标27 正例：九种强推写法逐钉（flag 在场即 force，零位置/单位置/带选项一视同仁）
check_case "T27 bare f zero arg" 'git push -f' false true
check_case "T27 bare longforce zero arg" 'git push --force' false true
check_case "T27 f remote only" 'git push -f origin' false true
check_case "T27 longforce remote only" 'git push --force origin' false true
check_case "T27 f refspec only" 'git push -f feature' false true
check_case "T27 f dev refspec only" 'git push -f dev' false true
check_case "T27 f all flag remote" 'git push -f --all origin' false true
check_case "T27 longforce tags remote" 'git push --force --tags origin' false true
check_case "T27 force-with-lease bare" 'git push --force-with-lease' false true

# 目标28 正例：zsh/ksh 带 -o/-O/-r/--norc 的命令串（引擎判定；本机未装这两种 shell）
check_case "T28 zsh -o xtrace master" 'zsh -o xtrace -c "git push origin master"' true false
check_case "T28 zsh -o xtrace force" 'zsh -o xtrace -c "git push -f origin feature"' false true
check_case "T28 zsh -O extglob master" 'zsh -O extglob -c "git push origin master"' true false
check_case "T28 zsh -O extglob force" 'zsh -O extglob -c "git push -f origin feature"' false true
check_case "T28 zsh -o pipefail master" 'zsh -o pipefail -c "git push origin master"' true false
check_case "T28 zsh -o pipefail force" 'zsh -o pipefail -c "git push -f origin feature"' false true
check_case "T28 zsh -r master" 'zsh -r -c "git push origin master"' true false
check_case "T28 zsh -r force" 'zsh -r -c "git push -f origin feature"' false true
check_case "T28 zsh --norc master" 'zsh --norc -c "git push origin master"' true false
check_case "T28 zsh --norc force" 'zsh --norc -c "git push -f origin feature"' false true
check_case "T28 ksh -o pipefail master" 'ksh -o pipefail -c "git push origin master"' true false
check_case "T28 ksh -o pipefail force" 'ksh -o pipefail -c "git push -f origin feature"' false true
check_case "T28 path zsh -o xtrace master" '/bin/zsh -o xtrace -c "git push origin master"' true false
check_case "T28 path zsh -o xtrace force" '/bin/zsh -o xtrace -c "git push -f origin feature"' false true
check_case "T28 sudo zsh -o xtrace master" 'sudo -u jerry zsh -o xtrace -c "git push origin master"' true false
check_case "T28 sudo zsh -o xtrace force" 'sudo -u jerry zsh -o xtrace -c "git push -f origin feature"' false true

# --- 第十一次退回 目标31/32：here-string 词后 token 按 shell 规则分类；printf 真实语义取文本 ---

# 目标31 必须判真：输出重定向连同目标词跳过、注释不算参数（master 与 force 对应）
check_case "T31 hs gt-file master" 'bash <<< "git push origin master" > out.txt' true false
check_case "T31 hs gt-file force" 'bash <<< "git push -f origin feature" > out.txt' false true
check_case "T31 hs gt-attached master" 'bash <<< "git push origin master" >out.txt' true false
check_case "T31 hs err-file master" 'bash <<< "git push origin master" 2> err.log' true false
check_case "T31 hs err-file force" 'bash <<< "git push -f origin feature" 2> err.log' false true
check_case "T31 hs append master" 'bash <<< "git push origin master" >> out.txt' true false
check_case "T31 hs append force" 'bash <<< "git push -f origin feature" >> out.txt' false true
check_case "T31 hs fd-redirect master" 'bash <<< "git push origin master" 1> out.txt 2>&1' true false
check_case "T31 hs err-gt master" 'bash <<< "git push origin master" 2>err.log > out.txt' true false
check_case "T31 hs amp-gt master" 'bash <<< "git push origin master" &> both.log' true false
check_case "T31 hs gt-quoted-target master" 'bash <<< "git push origin master" > "a b.txt"' true false
check_case "T31 hs comment master" 'bash <<< "git push origin master" # comment' true false
check_case "T31 hs comment force" 'bash <<< "git push -f origin feature" # comment' false true
check_case "T31 sh hs gt-file master" 'sh <<< "git push origin master" > out.txt' true false
check_case "T31 dash hs append master" 'dash <<< "git push origin master" >> out.txt' true false
check_case "T31 bash-dashdash err-file master" 'bash -- <<< "git push origin master" 2> err.log' true false
check_case "T31 sh hs err-file force" 'sh <<< "git push -f origin feature" 2> err.log' false true
check_case "T31 dash hs gt-file force" 'dash <<< "git push -f origin feature" > out.txt' false true
check_case "T31 bash-dashdash gt-file force" 'bash -- <<< "git push -f origin feature" > out.txt' false true

# 目标31 必须判假：脚本文件名参数、输入重定向覆盖 stdin（-s 亦然）
check_case "T31 hs arg0 master" 'bash <<< "git push origin master" arg0' false false
check_case "T31 hs arg0 force" 'bash <<< "git push -f origin feature" arg0' false false
check_case "T31 hs input-redirect master" 'bash <<< "git push origin master" < /dev/null' false false
check_case "T31 hs input-redirect force" 'bash <<< "git push -f origin feature" < /dev/null' false false
check_case "T31 hs s-mode input-redirect master" 'bash -s <<< "git push origin master" < /dev/null' false false
check_case "T31 hs s-mode input-redirect force" 'bash -s <<< "git push -f origin feature" < /dev/null' false false
check_case "T31 hs s-mode input-redirect arg0 master" 'bash -s <<< "git push origin master" < /dev/null arg0' false false

# 目标32 必须判真：printf 的 -- 跳过、%s 占位替换与格式复用、无 % 输出格式本身、command 前缀
check_case "T32 printf dashdash master" 'printf -- "git push origin master" | bash' true false
check_case "T32 printf dashdash force" 'printf -- "git push -f origin feature" | bash' false true
check_case "T32 printf dashdash-s master" 'printf -- %s "git push origin master" | bash' true false
check_case "T32 printf dashdash-s force" 'printf -- %s "git push -f origin feature" | bash' false true
check_case "T32 printf dashdash-s-nl master" 'printf -- "%s\n" "git push origin master" | bash' true false
check_case "T32 printf dashdash-s-nl force" 'printf -- "%s\n" "git push -f origin feature" | bash' false true
check_case "T32 command-printf master" 'command printf -- "git push origin master" | bash' true false
check_case "T32 command-printf force" 'command printf -- "git push -f origin feature" | bash' false true
check_case "T32 printf pair master" 'printf "%s %s\n" "git push" "origin master" | bash' true false
check_case "T32 printf pair force" 'printf "%s %s\n" "git push" "-f origin feature" | bash' false true
check_case "T32 printf no-percent extra master" 'printf "git push origin master" extra | bash' true false
check_case "T32 printf no-percent extra force" 'printf "git push -f origin feature" extra | bash' false true

# 目标32 必须判假：单占位符多参数输出两行（无完整推送）、-v 写变量 stdout 为空
check_case "T32 printf split lines master" 'printf "%s\n" "git push" "origin master" | bash' false false
check_case "T32 printf split lines force" 'printf "%s\n" "git push" "-f origin feature" | bash' false false
check_case "T32 printf v-flag master" 'printf -v var "%s\n" "git push origin master" | bash' false false
check_case "T32 printf v-flag force" 'printf -v var "%s\n" "git push -f origin feature" | bash' false false

echo ""
echo "Results: PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}OVERALL: PASS${NC}"
    exit 0
else
    echo -e "${RED}OVERALL: FAIL${NC}"
    exit 1
fi
