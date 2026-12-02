#!/bin/bash
# test_push_guard_devforge_exempt.sh
# dev-forge 仓库 push-guard 豁免 + repos.json 仓库门控作用域回归。
#
# 演进（Owner 正式方案 2026-11-03）：豁免升级为仓库门控作用域——
# 声明式门禁（rules.d/push-guard-gates.json）when 追加 repo op
# in:[kol,gqt]（凭 repos.json 注册的 origin git URL 判定），dev-forge
# 不在作用域即豁免。这里只指本地 gates 放行；远端 main 仍受 GitHub ruleset
# 约束，必须经 PR、保持线性且只开 rebase merge，不是直推 main 工作流。
# 演进（SEE-1527）：belt 豁免去字面量化——旧「命令串含 /dev-forge 子串」锚点
# 路径敏感（检出目录名不含字面量时 KOL/gqt 会话对 dev-forge 检出的合法 push
# 被跨仓误拦），改为 push 有效目标仓 origin URL ∈ 注册表 devforge 项判定
# （repo op target:push，-C/cd 链解析），路径形态无关。
# 脚本层（push-guard.sh Phase 1b）维持路径/URL 锚点豁免，与注册表解耦。
#
# 三层覆盖：
#   A. 脚本层：canonical/workdir 检出全守卫豁免；非 dev-forge 仍拦。
#   B. 引擎层：devforge 作用域外放行；注册仓（含 URL 归一化形态）deny；
#      未注册仓作用域外放行（正式语义：门禁只管注册仓）；注册表缺失 fail-open
#      + WARN 审计；belt = push 目标仓 URL 豁免（B8 家族 allow/deny 两侧对照，
#      断言与套件检出位置解耦）。hardener 轮补强（SEE-1527）：B8g–B8t 对抗钉
#      （解析链健壮性 + 不可解析保守语义 + 删除形态边界）、B9c–B9d 注册表损坏审计钉。
#   C. validator：gates 规则 VALID + repo op 结构校验（in[] XOR registered，
#      target:"push" 值域）。
#
# Test Type: Regression + Boundary
#
# 运行形态（GROUP A 特有）：A1–A5 以本检出的副本自身充当「canonical dev-forge
# 检出」，靠脚本层的路径/URL 锚点判定豁免，因此要求被检副本含 .git（完整 clone
# 或带 .git 的 worktree）。无 .git 的真副本（cp -a 后删 .git）会让锚点解析不出，
# A 组在任何提交头上都同样 5 败——这是运行形态差异，不是回归（QA §B-IX / LOW-2）。
set -uo pipefail

# 身份隔离：豁免与身份无关，锁非白名单 agent 钉住这一点（see954 同型）。
export MULTICA_AGENT_ID="a5c250e8-7277-466e-b45a-03f995c7206c"  # Bachi
export MULTICA_AGENT_NAME="Bachi"

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
NC='\033[0m'
PASS=0
FAIL=0

pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS + 1)); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL + 1)); }

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOK_SCRIPT="$REPO_ROOT/claude-hooks/scripts/push-guard.sh"
ENGINE="$REPO_ROOT/claude-hooks/unified/engine.js"
GATES_FILE="$REPO_ROOT/claude-hooks/unified/rules.d/push-guard-gates.json"
VALIDATOR="$REPO_ROOT/claude-hooks/validate-rules.js"
REG_FILE="$REPO_ROOT/claude-hooks/unified/repos.json"
RULES_V2="$REPO_ROOT/claude-hooks/unified/rules-v2.json"

KOL_GIT="https://github.com/tadki/KingOfLikes-Godot.git"

FIX="$(mktemp -d /tmp/pgdf-fixture.XXXXXX)"     # 脚本层/引擎层 fixture 仓
NEUTRAL="$(mktemp -d /tmp/pgdf-neutral.XXXXXX)" # 非 git 中性目录
STATE_DIR="$(mktemp -d /tmp/pgdf-state.XXXXXX)"
FIRE_LOG="$(mktemp -u /tmp/pgdf-fire.XXXXXX)"

# run_script <workdir> <command> → echo "exit\nstdout"
run_script() {
  local workdir="$1" cmd="$2"
  local input out rc
  input=$(printf '{"tool_input":{"command":"%s"}}' "$cmd")
  out=$( cd "$workdir" && unset PROJECT_ROOT TARGET_REPO_ROOT && \
         printf '%s' "$input" | bash "$HOOK_SCRIPT" 2>/dev/null )
  rc=$?
  echo "$rc"
  printf '%s' "$out"
}

# run_engine <workdir> <command> [registry-path-override|DEFAULT] [rules-file] → engine stdout
# reg=DEFAULT 时不注入 HOOK_REPO_REGISTRY——钉住引擎默认注册表路径解析（生产口径）
run_engine() {
  local workdir="$1" cmd="$2" reg="${3:-$REG_FILE}" rules="${4:-$GATES_FILE}"
  local envreg=""
  [ "$reg" != "DEFAULT" ] && envreg="HOOK_REPO_REGISTRY=$reg"
  ( cd "$workdir" && \
    printf '{"tool_name":"Bash","hook_event_name":"PreToolUse","tool_input":{"command":"%s"}}' "$cmd" | \
    env UNIFIED_RULES_FILE="$rules" $envreg HOOK_STATE_DIR="$STATE_DIR" \
    HOOK_FIRE_LOG="$FIRE_LOG" HOOK_SCOPE_ID="pgdf-exempt-suite" \
    node "$ENGINE" 2>/dev/null )
}

echo "============================================"
echo "  dev-forge push-guard exemption + repo gating scope"
echo "  Date: $(date -Iseconds)"
echo "============================================"

# --- Group A: push-guard.sh 脚本层豁免 ---
echo ""
echo -e "${CYAN}--- Group A: script-layer exemption ---${NC}"

sa() { # script-assert <label> <workdir> <cmd> <expected-exit> [expect-passthrough]
  local label="$1" workdir="$2" cmd="$3" want="$4" pt="${5:-}"
  local res out rc
  res=$(run_script "$workdir" "$cmd")
  rc=$(echo "$res" | head -1)
  out=$(echo "$res" | tail -n +2)
  local input; input=$(printf '{"tool_input":{"command":"%s"}}' "$cmd")
  if [ "$rc" -eq "$want" ]; then
    if [ -n "$pt" ] && [ "$out" != "$input" ]; then
      fail "$label — exit ok but stdout != passthrough (got: $out)"
      return
    fi
    pass "$label (exit $want)"
  else
    fail "$label — exit: got $rc, expected $want"
  fi
}

sa "A1 canonical 检出 master 直推 → 0+透传" "$REPO_ROOT" "git push origin main" 0 pt
sa "A2 canonical 检出 force-push → 0+透传"  "$REPO_ROOT" "git push --force-with-lease origin main" 0 pt
sa "A3 canonical 检出 no-refspec(main) → 0+透传" "$REPO_ROOT" "git push" 0 pt
sa "A4 子目录 cwd（claude-hooks/）→ 0+透传" "$REPO_ROOT/claude-hooks" "git push origin main" 0 pt
sa "A5 外部 cwd + git -C dev-forge → 0+透传" "$NEUTRAL" "git -C $REPO_ROOT push origin main" 0 pt

# 控制组 fixture：普通 origin（URL 不含 dev-forge），force 仍被拦（脚本层不依赖注册表）
git init -q -b master "$FIX/work"
git -C "$FIX/work" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git init -q --bare "$FIX/origin.git"
git -C "$FIX/work" remote add origin "$FIX/origin.git"
git -C "$FIX/work" push -q -u origin master 2>/dev/null
# E1 单轨改约：force 拦截唯一防线 = gates（脚本 force 段已删）——脚本层对
# 非 dev-forge 仓 force-push 不再拦（透传），deny 由引擎 gates 层承担（见 B7）。
sa "A6 非 dev-forge 仓 force-push → 0+透传（拦截归 gates，E1 单轨）" "$FIX/work" "git push --force origin master" 0 pt

# URL 锚点组：workdir 检出（根 ≠ 部署位），origin URL 含 dev-forge → 豁免
git init -q -b master "$FIX/work2"
git -C "$FIX/work2" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git init -q --bare "$FIX/dev-forge.git"
git -C "$FIX/work2" remote add origin "$FIX/dev-forge.git"
git -C "$FIX/work2" push -q -u origin master 2>/dev/null
sa "A7 workdir 检出 origin 含 dev-forge → 0+透传" "$FIX/work2" "git push origin master" 0 pt

# 引擎层 fixture：注册仓 origin（真实 KOL URL）+ GQT ssh 形态（归一化钉子）
git init -q -b master "$FIX/work_kol"
git -C "$FIX/work_kol" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX/work_kol" remote add origin "$KOL_GIT"
git init -q -b master "$FIX/work_gqt_ssh"
git -C "$FIX/work_gqt_ssh" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX/work_gqt_ssh" remote add origin "ssh://git@github.com/tadki/godot-qa-toolkit"
git init -q -b master "$FIX/work_scp"
git -C "$FIX/work_scp" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX/work_scp" remote add origin "git@github.com:tadki/KingOfLikes-Godot"
# B8 家族（SEE-1527）目标 fixture：origin = 注册表 devforge URL；路径由 mktemp
# 随机目录 + work_df_url 构成，刻意不含 /dev-forge 字面量 —— 旧字面量 belt 在此
# 必 MISS（跨仓误拦回归钉），新锚点按 URL 判定 → 断言与套件检出位置解耦。
git init -q -b main "$FIX/work_df_url"
git -C "$FIX/work_df_url" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX/work_df_url" remote add origin "https://github.com/tadki/dev-forge.git"
# 字面量对照 fixture：路径含 /dev-forge 但 origin 未注册 —— 字面量不再是豁免依据
git init -q -b main "$FIX/dev-forge-literal"
git -C "$FIX/dev-forge-literal" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX/dev-forge-literal" remote add origin "$FIX/origin.git"
# hardener 对抗钉 fixtures（SEE-1527）：scp 形态 origin 的 devforge 检出（belt 侧
# URL 归一化钉）+ 无 origin 的 git 检出（目标不可解析保守方向钉）
git init -q -b main "$FIX/work_df_scp"
git -C "$FIX/work_df_scp" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$FIX/work_df_scp" remote add origin "git@github.com:tadki/dev-forge"
git init -q -b master "$FIX/work_noorigin"
git -C "$FIX/work_noorigin" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init

# --- Group B: 引擎层 repo 作用域门禁 ---
echo ""
echo -e "${CYAN}--- Group B: engine-layer repo-scoped gates ---${NC}"

ea() { # engine-assert <label> <workdir> <cmd> <expect: allow|deny> [deny-grep] [registry-override]
  local label="$1" workdir="$2" cmd="$3" expect="$4" pattern="${5:-}" reg="${6:-$REG_FILE}"
  local out
  out=$(run_engine "$workdir" "$cmd" "$reg")
  if [ "$expect" = "allow" ]; then
    if [ -z "$out" ]; then pass "$label — no deny"; else fail "$label — unexpected output: $out"; fi
  else
    if printf '%s' "$out" | grep -q "permissionDecision.:.deny" && \
       { [ -z "$pattern" ] || printf '%s' "$out" | grep -q "$pattern"; }; then
      pass "$label — denied"
    else
      fail "$label — expected deny ($pattern), got: $out"
    fi
  fi
}

ea "B1 devforge canonical master 直推 → 作用域外放行" "$REPO_ROOT" "git push origin main" allow
ea "B2 devforge 子目录 cwd → 作用域外放行" "$REPO_ROOT/claude-hooks" "git push origin main" allow
ea "B3 devforge canonical force → 作用域外放行" "$REPO_ROOT" "git push --force origin main" allow
ea "B4 未注册仓 master 直推 → 作用域外放行（门禁只管注册仓）" "$FIX/work" "git push origin main" allow
ea "B5 未注册仓 force → 作用域外放行" "$FIX/work" "git push --force origin feature/x" allow
ea "B6 注册仓 kol（真实 origin URL）master 直推 → deny" "$FIX/work_kol" "git push origin main" deny "禁止直接 push"
ea "B7 注册仓 gqt（ssh 形态 URL 归一化）force → deny" "$FIX/work_gqt_ssh" "git push --force origin feature/x" deny "禁止 force-push"

# B8 家族（SEE-1527）：belt = push 有效目标仓 origin URL ∈ devforge 注册项，
# -C/cd 链解析、路径形态无关；deny 侧钉豁免不外溢（未注册目标 / 复合命令
# all 口径 / 路径含字面量但 origin 未注册均不豁免，字面量不再有豁免力）。
ea "B8 kol 会话 -C 无字面量 devforge 检出 push → 目标仓 URL 豁免" "$FIX/work_kol" "git -C $FIX/work_df_url push origin main" allow
ea "B8b kol 会话 -C devforge 检出 force → 同锚豁免（force gate）" "$FIX/work_kol" "git -C $FIX/work_df_url push --force origin feature/x" allow
ea "B8c kol 会话 cd devforge 检出 push → cd 链解析豁免" "$FIX/work_kol" "cd $FIX/work_df_url && git push origin main" allow
ea "B8d kol 会话 -C 未注册仓 push → 不豁免 deny" "$FIX/work_kol" "git -C $FIX/work push origin main" deny "禁止直接 push"
ea "B8e kol 会话 devforge+未注册 复合 push → all 口径不豁免 deny" "$FIX/work_kol" "git -C $FIX/work_df_url push origin main && git -C $FIX/work push origin main" deny "禁止直接 push"
ea "B8f kol 会话 -C 含字面量路径但 origin 未注册 push → 字面量不再豁免 deny" "$FIX/work_kol" "git -C $FIX/dev-forge-literal push origin main" deny "禁止直接 push"

# B8g–B8t（hardener 对抗补强，SEE-1527）：现有断言未覆盖的豁免形态与保守方向。
# allow 侧钉解析链健壮性（相对 -C/cd、多跳 cd 重锚、尾斜杠、scp origin、
# all 口径满足的复合命令）；deny 侧钉不可解析保守语义（cd 变量插值/无参/
# 毒化未被重锚、非 git 目录、无 origin 检出）与删除形态边界（纯 --delete
# 不走本门、冒号 refspec 删除仍属 master 门）。LOW 观察项实测中发现的
# 门禁弱化形态（-p/-P 吞词、单 &/| 复合、--delete 混合 refspec 等）行为
# 当前为 allow，不属钉子范围，已另行登记上报。
ea "B8g kol 会话 -C 相对路径 devforge 检出 → 相对解析豁免" "$FIX/work_kol" "git -C ../work_df_url push origin main" allow
ea "B8h kol 会话 cd 相对路径 devforge 检出 → cd 链相对解析豁免" "$FIX/work_kol" "cd ../work_df_url && git push origin main" allow
ea "B8i kol 会话 -C scp 形态 origin devforge 检出 → 归一化豁免" "$FIX/work_kol" "git -C $FIX/work_df_scp push origin main" allow
ea "B8j kol 会话 cd 多跳重锚 devforge 检出 → 链尾锚豁免" "$FIX/work_kol" "cd /tmp && cd $FIX/work_df_url && git push origin main" allow
ea "B8k kol 会话 -C 尾斜杠路径 → resolve 归一豁免" "$FIX/work_kol" "git -C $FIX/work_df_url/ push origin main" allow
ea "B8l kol 会话 双 devforge 复合 push → all 口径满足豁免" "$FIX/work_kol" "git -C $FIX/work_df_url push origin main && git -C $FIX/work_df_url push origin feature/x" allow
ea "B8m kol 会话 cd 后相对 -C devforge → 链上相对解析豁免" "$FIX/work_kol" "cd $FIX && git -C work_df_url push origin main" allow
ea "B8n kol 会话 cd 变量插值 + -C devforge → 插值毒化不豁免 deny" "$FIX/work_kol" "cd \$PGDF_NOVAR && git -C $FIX/work_df_url push origin main" deny "禁止直接 push"
ea "B8o kol 会话 cd 无参 + -C devforge → 无参毒化不豁免 deny" "$FIX/work_kol" "cd && git -C $FIX/work_df_url push origin main" deny "禁止直接 push"
ea "B8p kol 会话 -C 非 git 目录 → 目标不可解析不豁免 deny" "$FIX/work_kol" "git -C $NEUTRAL push origin main" deny "禁止直接 push"
ea "B8q kol 会话 -C 无 origin git 检出 → 无 URL 不豁免 deny" "$FIX/work_kol" "git -C $FIX/work_noorigin push origin main" deny "禁止直接 push"
ea "B8r kol 会话 好锚→插值 cd→-C devforge → 毒化未被重锚不豁免 deny" "$FIX/work_kol" "cd $FIX/work_df_url && cd \$PGDF_NOVAR && git -C $FIX/work_df_url push origin main" deny "禁止直接 push"
ea "B8s kol 会话 --delete 纯删除 → 不走本门放行" "$FIX/work_kol" "git -C $FIX/work_kol push origin --delete tmpb" allow
ea "B8t kol 会话 :refs/heads/main 冒号删除形态 → 仍属 master 门 deny" "$FIX/work_kol" "git -C $FIX/work_kol push origin :refs/heads/main" deny "禁止直接 push"

# 注册表缺失 → repo op 恒 false（fail-open 门禁）+ WARN 审计
ea "B9 注册表缺失 → 门禁 fail-open 放行" "$FIX/work_kol" "git push origin main" allow "" "/nonexistent/pgdf-registry.json"
if grep -q "repo-registry-unavailable" "$FIRE_LOG" 2>/dev/null; then
  pass "B9b 注册表缺失 WARN 已入 firelog 审计"
else
  fail "B9b — firelog 缺 repo-registry-unavailable 行"
fi

# B9c/B9d（hardener 补强，SEE-1527）：注册表损坏（JSON 不可解析）→ 与缺失路径
# 同族 fail-open 放行，但走 repo-registry-parse 告警码——审计码分形钉。
BAD_REG="$FIX/reg-bad.json"; printf '{oops' > "$BAD_REG"
ea "B9c 注册表损坏 → 门禁 fail-open 放行" "$FIX/work_kol" "git push origin main" allow "" "$BAD_REG"
if grep -q "repo-registry-parse" "$FIRE_LOG" 2>/dev/null; then
  pass "B9d 注册表损坏 parse WARN 已入 firelog 审计"
else
  fail "B9d — firelog 缺 repo-registry-parse 行"
fi

# B10（CRITICAL 回归，review PR#51）：生产默认口径——configFile = unified/rules-v2.json
# 且不注入 HOOK_REPO_REGISTRY，引擎必须经 __dirname 默认解析找到 repos.json → deny。
# 默认路径若解析错误（曾经 dirname³ 锚错为 <repo>/unified/），此处将放行而非 deny。
FIRE_B10=$(mktemp -u /tmp/pgdf-b10.XXXXXX)
B10_OUT=$( cd "$FIX/work_kol" && \
  printf '{"tool_name":"Bash","hook_event_name":"PreToolUse","tool_input":{"command":"git push origin main"}}' | \
  env UNIFIED_RULES_FILE="$RULES_V2" HOOK_STATE_DIR="$STATE_DIR" \
      HOOK_FIRE_LOG="$FIRE_B10" HOOK_SCOPE_ID="pgdf-b10" \
      node "$ENGINE" 2>/dev/null )
if printf '%s' "$B10_OUT" | grep -q "permissionDecision.:.deny"; then
  pass "B10 默认注册表路径（rules-v2 config + 无 env）→ deny"
else
  fail "B10 — 默认路径解析失败（期望 deny）: $B10_OUT"
fi
if grep -q "repo-registry-unavailable" "$FIRE_B10" 2>/dev/null; then
  fail "B10b — 默认路径不应产生注册表缺失 WARN"
else
  pass "B10b 默认路径无缺失 WARN"
fi

# B11：scp 形态 origin（git@host:path，无 .git 后缀）→ 归一化命中注册仓
ea "B11 注册仓 kol scp 形态 master 直推 → deny" "$FIX/work_scp" "git push origin main" deny "禁止直接 push"

# B12：registered:true 端到端 + git 多 URL 数组注册
C3_RULES=$(mktemp -u /tmp/pgdf-c3.XXXXXX).json
C3_REG=$(mktemp -u /tmp/pgdf-c3.XXXXXX).json
cat > "$C3_RULES" <<'EOF'
{"version":2,"rules":[{"name":"repo-reg-hit","on":{"in":["PreToolUse"]},"when":{"op":"repo","registered":true},"action":[{"op":"context","message":"[reg-hit] registered repo"}]}]}
EOF
cat > "$C3_REG" <<EOF
{"version":1,"repos":[{"id":"kolsplit","git":["$KOL_GIT","git@github.com:tadki:KingOfLikes-Godot"]}]}
EOF
C3_HIT=$(run_engine "$FIX/work_kol" "git status" "$C3_REG" "$C3_RULES")
if printf '%s' "$C3_HIT" | grep -q "additionalContext" && printf '%s' "$C3_HIT" | grep -q "reg-hit"; then
  pass "B12a registered:true 命中（多 URL 数组注册）→ context 注入"
else
  fail "B12a — 期望 reg-hit context，got: $C3_HIT"
fi
C3_MISS=$(run_engine "$FIX/work" "git status" "$C3_REG" "$C3_RULES")
if [ -z "$C3_MISS" ]; then
  pass "B12b 未注册仓 registered:true 不命中 → 无输出"
else
  fail "B12b — 未注册仓意外命中: $C3_MISS"
fi
rm -f "$C3_RULES" "$C3_REG"

# --- Group C: validator ---
echo ""
echo -e "${CYAN}--- Group C: rules validator ---${NC}"

VOUT=$(node "$VALIDATOR" "$GATES_FILE" 2>&1)
VRC=$?
if [ "$VRC" -eq 0 ] && echo "$VOUT" | grep -q "2 rules, 2 valid, 0 invalid"; then
  pass "C1 gates 规则（repo op 作用域）整体 VALID"
else
  fail "C1 validator: rc=$VRC out=$VOUT"
fi

# repo op 结构校验矩阵：in[] ok / registered ok / 双填 INVALID / 双空 INVALID
C_TMP=$(mktemp -u /tmp/pgdf-rules.XXXXXX).json
cat > "$C_TMP" <<'EOF'
{"version":2,"rules":[
 {"name":"repo-in-ok","on":{"in":["PreToolUse"]},"when":{"op":"repo","in":["kol"]},"action":[{"op":"context","message":"x"}]},
 {"name":"repo-reg-ok","on":{"in":["PreToolUse"]},"when":{"op":"repo","registered":true},"action":[{"op":"context","message":"x"}]},
 {"name":"repo-both-bad","on":{"in":["PreToolUse"]},"when":{"op":"repo","in":["kol"],"registered":true},"action":[{"op":"context","message":"x"}]},
 {"name":"repo-empty-bad","on":{"in":["PreToolUse"]},"when":{"op":"repo"},"action":[{"op":"context","message":"x"}]}
]}
EOF
C_OUT=$(node "$VALIDATOR" "$C_TMP" 2>&1); C_RC=$?
if [ "$C_RC" -eq 1 ] \
   && echo "$C_OUT" | grep -q "VALID   repo-in-ok" \
   && echo "$C_OUT" | grep -q "VALID   repo-reg-ok" \
   && echo "$C_OUT" | grep -q "INVALID repo-both-bad" \
   && echo "$C_OUT" | grep -q "INVALID repo-empty-bad"; then
  pass "C2 repo op 结构矩阵（in/registered XOR）符合预期"
else
  fail "C2 validator 矩阵: rc=$C_RC out=$C_OUT"
fi
rm -f "$C_TMP"

# --- Summary ---
rm -rf "$FIX" "$NEUTRAL" "$STATE_DIR"; rm -f "$FIRE_LOG" "$FIRE_B10"
echo ""
echo "============================================"
echo -e "${CYAN}Results:${NC} ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}"
echo "============================================"
[ "$FAIL" -eq 0 ] && echo -e "${GREEN}Overall: PASS${NC}" && exit 0 \
  || echo -e "${RED}Overall: FAIL ($FAIL failures)${NC}" && exit 1
