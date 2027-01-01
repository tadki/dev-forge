#!/bin/bash
# test_run_all_output_guard.sh — SEE-1838 §SPEC-012：聚合 runner 不得把
# 「退出码 0 但输出含 bash 报错（command not found / not defined）」判 GREEN。
# 隔离机制沿用 test_v2_unified_engine_p0.sh 21d：run_all.sh 副本的 REPO_ROOT
# 指向临时 fixture 子树，glob 只发现 fixture 内的假套件，不会递归跑到本测试
# 或其它真实套件。所有断言均为行为断言（退出码与输出文本）。
set -uo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; NC='\033[0m'
PASS=0; FAIL=0
pass() { echo -e "  ${GREEN}[PASS]${NC} $1"; PASS=$((PASS+1)); }
fail() { echo -e "  ${RED}[FAIL]${NC} $1"; FAIL=$((FAIL+1)); }

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REAL_RUNNER="$REPO_ROOT/tests/run_all.sh"
REAL_VALIDATOR=""
for _v in "$REPO_ROOT/packages/engine/tests/validator.test.mjs" "$REPO_ROOT/tests/validator.test.mjs"; do
    [ -f "$_v" ] && { REAL_VALIDATOR="$_v"; break; }
done
[ -n "$REAL_VALIDATOR" ] || { echo "FAIL: validator.test.mjs not found"; exit 1; }

FIXTURE="$(mktemp -d "${TMPDIR:-/tmp}/run_all_guard.XXXXXX")"
trap 'rm -rf "$FIXTURE"' EXIT

# build_runner <dir> <validator_path>：把真实 run_all.sh 原样复制逻辑装进隔离树，
# 仅重定向 REPO_ROOT 与 VALIDATOR（沿用 21d 的锚点替换）。
build_runner() {
    local dir="$1" val="$2"
    mkdir -p "$dir/tests"
    printf '#!/bin/bash\necho base-ok\nexit 0\n' > "$dir/tests/test_00_base_ok.sh"
    python3 - "$REAL_RUNNER" "$dir/run_all.sh" "$dir" "$val" <<'PYEOF'
import sys
src, dst, root, val = sys.argv[1:5]
s = open(src, encoding="utf-8").read()
r_old = 'REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"'
assert r_old in s, "REPO_ROOT anchor missing in run_all.sh"
s = s.replace(r_old, f'REPO_ROOT={root!r}')
assert 'VALIDATOR=""' in s, "VALIDATOR anchor missing in run_all.sh"
s = s.replace('VALIDATOR=""', f'VALIDATOR={val!r}', 1)
open(dst, "w", encoding="utf-8").write(s)
PYEOF
}

# 1. 健康基线：fixture 全绿
F_CLEAN="$FIXTURE/clean"
build_runner "$F_CLEAN" "$REAL_VALIDATOR"
OUT=$(bash "$F_CLEAN/run_all.sh" 2>&1); RC=$?
if [ "$RC" -eq 0 ] && echo "$OUT" | grep -q "ALL GREEN"; then
    pass "clean fixture: run_all exit 0 + ALL GREEN"
else
    fail "clean fixture: expected exit 0 ALL GREEN, got rc=$RC: $(echo "$OUT" | tail -5)"
fi

# 2. §SPEC-012 正例：退出码 0 + 输出含 bash 'command not found' 的假套件
#    -> run_all 退出码 1、打印套件名与报错行，validator 段不受影响
printf '#!/bin/bash\nnonexistent_helper_see1838_guard --run\nexit 0\n' > "$F_CLEAN/tests/test_fake_missing_cmd.sh"
OUT=$(bash "$F_CLEAN/run_all.sh" 2>&1); RC=$?
if [ "$RC" -ne 0 ] && echo "$OUT" | grep -q "test_fake_missing_cmd.sh" \
    && echo "$OUT" | grep -q "command not found" \
    && echo "$OUT" | grep -A1 "node --test validator" | grep -q "GREEN"; then
    pass "fake suite exit 0 with 'command not found' -> run_all exit $RC, names suite + error line, validator GREEN"
else
    fail "fake 'command not found' suite not caught properly (rc=$RC). Output:
$(echo "$OUT" | tail -20)"
fi

# 3. §SPEC-012 撤掉假套件后同命令恢复全绿
rm -f "$F_CLEAN/tests/test_fake_missing_cmd.sh"
OUT=$(bash "$F_CLEAN/run_all.sh" 2>&1); RC=$?
if [ "$RC" -eq 0 ] && echo "$OUT" | grep -q "ALL GREEN"; then
    pass "after removing fake suite: run_all exit 0 + ALL GREEN"
else
    fail "after removing fake suite: expected ALL GREEN, got rc=$RC"
fi

# 4. 'not defined' 形态同判红
printf '#!/bin/bash\necho "bash: line 1: missing_value: not defined" >&2\nexit 0\n' > "$F_CLEAN/tests/test_fake_not_defined.sh"
OUT=$(bash "$F_CLEAN/run_all.sh" 2>&1); RC=$?
if [ "$RC" -ne 0 ] && echo "$OUT" | grep -q "test_fake_not_defined.sh" \
    && echo "$OUT" | grep -q "not defined"; then
    pass "fake suite exit 0 with 'not defined' -> run_all exit $RC, names suite + error line"
else
    fail "fake 'not defined' suite not caught (rc=$RC): $(echo "$OUT" | tail -10)"
fi
rm -f "$F_CLEAN/tests/test_fake_not_defined.sh"

# 5. node --test 校验器段同口径：校验器输出含报错短语、退出码 0 也判 FAIL
FAKE_VAL="$FIXTURE/fake_validator.mjs"
printf 'console.log("bash: line 1: nonexistent_tool: command not found");\nprocess.exit(0);\n' > "$FAKE_VAL"
F_VAL="$FIXTURE/val_case"
build_runner "$F_VAL" "$FAKE_VAL"
OUT=$(bash "$F_VAL/run_all.sh" 2>&1); RC=$?
if [ "$RC" -ne 0 ] && echo "$OUT" | grep -q "validator=" \
    && echo "$OUT" | grep -q "command not found" \
    && echo "$OUT" | grep -q "test_00_base_ok.sh"; then
    pass "validator exit 0 with 'command not found' in output -> validator FAIL"
else
    fail "validator output error not caught (rc=$RC). Output:
$(echo "$OUT" | tail -15)"
fi

echo ""
echo "test_run_all_output_guard: PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
    exit 0
else
    exit 1
fi
