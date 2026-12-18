#!/bin/bash
# SEE-1762 §SPEC-001～007：forge run 消费 ref 后第一个位置上的 `--` 分隔符（行为套件）。
#   A1  forge run <ref> -- --output ./x.md → 被调脚本收到 --output ./x.md（§SPEC-001）
#   A2  forge run <ref> --output ./x.md    → 收到 --output ./x.md，行为不变（§SPEC-002）
#   A3  forge run <ref>                    → 收到 0 个参数、退出码 0，行为不变（§SPEC-003）
#   A4  forge run <ref> --                 → 收到 0 个参数（§SPEC-004）
#   A5  forge run <ref> -- -- x            → 收到 -- x（只消费首位 `--`，§SPEC-004）
#   A6  forge run <ref> a -- b             → 收到 a -- b（非首位的 `--` 原样透传，§SPEC-004）
#   A7  forge run <ref> -- --fail          → forge run 退出码 = 被调脚本的 3（§SPEC-005）
# 修前红/修后绿：基线（origin/main @ fa77562）A1、A4、A5 FAIL，其余 PASS；修复后全 PASS。
# 黑盒：把 bin/forge 当命令调用，只断言其 stdout（桩脚本逐行回显参数）、退出码；
# 不读源码文本。自包含：全部状态在 mktemp fixture 内，四变量
# DEVFORGE_ROOT / FORGE_ASSETS_ROOT / FORGE_PROJECTIONS_ROOT / HOME 全指临时目录——
# HOME 必须隔离：bin/forge 把投影线根写死在 $HOME/.local/share/dev-forge/projection-git
# （不受 FORGE_PROJECTIONS_ROOT 控制），forge run 首次物化投影会经 pcommit 写它，
# HOME 不隔离就会写真实的投影线仓。
# Run:    bash tests/test_forge_run_args_see1762.sh
set -uo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; NC='\033[0m'
PASS=0; FAIL=0; RESULTS=()
pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS+1)); RESULTS+=("PASS|$1"); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL+1)); RESULTS+=("FAIL|$1"); }
separator() { echo ""; echo -e "${CYAN}--- $1 ---${NC}"; }

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FORGE="$REPO_ROOT/bin/forge"

T_ROOT="$(mktemp -d /tmp/see1762-forge-run-args.XXXXXX)"
export HOME="$T_ROOT/home"
export DEVFORGE_ROOT="$T_ROOT/devforge"
export FORGE_ASSETS_ROOT="$T_ROOT/assets"
export FORGE_PROJECTIONS_ROOT="$T_ROOT/projections"
mkdir -p "$HOME" "$DEVFORGE_ROOT" "$FORGE_ASSETS_ROOT" "$FORGE_PROJECTIONS_ROOT"

trap 'rm -rf "$T_ROOT"' EXIT

REF="autopilot:see1762_stub"
STUB_OUT="$T_ROOT/stub.out"
FORGE_ERR="$T_ROOT/forge.err"
RC=0

setup_fixture() {
  mkdir -p "$FORGE_ASSETS_ROOT/autopilots"
  # 桩脚本：把收到的参数逐行打印到 stdout（forge run 的 stdout 即桩的输出）；
  # 收到 --fail 时以 3 退出（A7 的退出码透传判据）
  cat > "$FORGE_ASSETS_ROOT/autopilots/stub.sh" <<'STUB'
#!/usr/bin/env bash
for a in "$@"; do printf '%s\n' "$a"; done
for a in "$@"; do
  if [ "$a" = "--fail" ]; then exit 3; fi
done
exit 0
STUB
  chmod +x "$FORGE_ASSETS_ROOT/autopilots/stub.sh"
  jq -n --arg ref "$REF" \
    '{_comment:"SEE-1762 行为套件夹具", entries: {($ref): {kind:"autopilot", name:"see1762 args stub", truth_files:["autopilots/stub.sh"], proj_rel:"autopilots/see1762_stub", run:"bash {proj}/stub.sh"}}}' \
    > "$DEVFORGE_ROOT/forge-registry.json"
}

# run_forge <run-args...>：黑盒调用 bin/forge run；桩的参数回显落 STUB_OUT
run_forge() {
  "$FORGE" run "$@" > "$STUB_OUT" 2> "$FORGE_ERR"
  RC=$?
}

# expect_args <期望参数...>：桩收到的参数（逐行）与期望完全一致
expect_args() {
  if [ $# -eq 0 ]; then
    [ ! -s "$STUB_OUT" ]
  else
    printf '%s\n' "$@" | diff -q - "$STUB_OUT" > /dev/null
  fi
}

# =====================================================================
separator "A. forge run 的 -- 分隔符语义（§SPEC-001～005）"
# =====================================================================

setup_fixture

# A1 (§SPEC-001): 带分隔符调用——只传 `--` 之后的参数，分隔符本身不传
run_forge "$REF" -- --output ./x.md
if [ "$RC" -eq 0 ] && expect_args --output ./x.md; then
    pass "A1: forge run <ref> -- --output ./x.md → 桩收到 --output ./x.md"
else
    fail "A1: rc=$RC, 桩实际收到: $(tr '\n' ' ' < "$STUB_OUT")"
fi

# A2 (§SPEC-002): 不带分隔符——参数原样透传，行为不变
run_forge "$REF" --output ./x.md
if [ "$RC" -eq 0 ] && expect_args --output ./x.md; then
    pass "A2: forge run <ref> --output ./x.md → 桩收到 --output ./x.md（行为不变）"
else
    fail "A2: rc=$RC, 桩实际收到: $(tr '\n' ' ' < "$STUB_OUT")"
fi

# A3 (§SPEC-003): 无参数——收到 0 个参数、退出码 0
run_forge "$REF"
if [ "$RC" -eq 0 ] && expect_args; then
    pass "A3: forge run <ref> → 桩收到 0 个参数、退出码 0"
else
    fail "A3: rc=$RC, 桩实际收到: $(tr '\n' ' ' < "$STUB_OUT")"
fi

# A4 (§SPEC-004): 只有分隔符——收到 0 个参数
run_forge "$REF" --
if [ "$RC" -eq 0 ] && expect_args; then
    pass "A4: forge run <ref> -- → 桩收到 0 个参数"
else
    fail "A4: rc=$RC, 桩实际收到: $(tr '\n' ' ' < "$STUB_OUT")"
fi

# A5 (§SPEC-004): 双 `--`——只消费第一个，第二个及其后参数原样透传
run_forge "$REF" -- -- x
if [ "$RC" -eq 0 ] && expect_args -- x; then
    pass "A5: forge run <ref> -- -- x → 桩收到 -- x"
else
    fail "A5: rc=$RC, 桩实际收到: $(tr '\n' ' ' < "$STUB_OUT")"
fi

# A6 (§SPEC-004): 非首位的 `--`——原样透传，不被消费
run_forge "$REF" a -- b
if [ "$RC" -eq 0 ] && expect_args a -- b; then
    pass "A6: forge run <ref> a -- b → 桩收到 a -- b"
else
    fail "A6: rc=$RC, 桩实际收到: $(tr '\n' ' ' < "$STUB_OUT")"
fi

# A7 (§SPEC-005): 被调脚本的退出码原样成为 forge run 的退出码（桩收到 --fail → 3）
run_forge "$REF" -- --fail
if [ "$RC" -eq 3 ]; then
    pass "A7: forge run <ref> -- --fail → 退出码 3（桩退出码透传）"
else
    fail "A7: 期望退出码 3，实际 rc=$RC"
fi

# =====================================================================
separator "Summary"
echo ""
echo -e "${CYAN}Results:${NC}"
echo -e "  ${GREEN}Passed:${NC} $PASS"
echo -e "  ${RED}Failed:${NC} $FAIL"
echo ""
if [ "$FAIL" -eq 0 ]; then
    echo -e "${GREEN}Overall: PASS${NC}"
    exit 0
else
    echo -e "${RED}Overall: FAIL ($FAIL failures)${NC}"
    for R in "${RESULTS[@]}"; do
        [[ "$R" == FAIL* ]] && echo -e "  ${RED}x${NC} ${R#FAIL|}"
    done
    exit 1
fi
