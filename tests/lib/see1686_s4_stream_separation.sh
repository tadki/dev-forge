#!/usr/bin/env bash
# SEE-1686 S4 shared case: launch 解析库只认规范检出——规范检出缺失（夹具根指向
# 不存在路径）时 stderr 有告警、stdout 的 SessionStart JSON 仍可解析（单流取证，
# 不经 run_hook 合流）。
#
# 两棵 repo-checkout 套件（test_repo_checkout_see1676.sh 与其 _hardener.sh）各自
# 独立运行、都需要这条 S4 判别，原先各有一份逐字重复的用例；此处收敛为一份共享
# 实现，两个套件仍各自调用一次，覆盖不减少、断言不削弱。
#
# 调用方须先定义：new_case_env / make_bare / write_resources / get_hint /
# assert_contains，以及 HOOK_SCRIPT / CASE_BIN / CASE_WD / CASE_STATE。
assert_s4_canonical_missing_stream_separation() {
    local case_name="$1"
    new_case_env "$case_name"
    make_bare dev-forge > /dev/null
    write_resources "$CASE_WD" "dev-forge" dev-forge

    local errlog="$CASE_STATE/hook-stderr.log" out hint
    out=$( cd "$CASE_WD" && GODOT_MCP_CANONICAL_ROOT="$CASE_STATE/no-such-canonical" \
        PATH="$CASE_BIN:$PATH" bash "$HOOK_SCRIPT" 2>"$errlog" || true )
    hint=$(get_hint "$out")

    assert_contains "$(cat "$errlog" 2>/dev/null)" "规范检出缺失" \
        "stderr carries canonical-missing warning when canonical absent"
    assert_contains "$hint" "cd 到 'dev-forge'" \
        "stdout JSON still parseable (hint intact) despite the stderr warning"
}
