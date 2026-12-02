#!/bin/bash
# SEE-1676 hardener (§SPEC-010): pin the decision-tier PRECEDENCE.
#
# Owner ruling order is "repo name == project_title → name prefixed by
# project_title → first github_repo". The SEE-1676 behavior suite covers each
# tier, but never a prefix-shadow that appears BEFORE the exact-equality match,
# so swapping the two tiers (evaluating prefix first) went undetected. These
# cases pin equality-over-prefix: when a repo whose name merely starts with the
# title precedes the repo whose name equals the title, the exact match wins.
#
# Fixture remotes are LOCAL bare repos only; every checkout/push lands on them.
# Behavioral assertions only; each case is self-contained.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK_SCRIPT="$SCRIPT_DIR/../claude-hooks/scripts/repo-checkout.sh"

PASS=0
FAIL=0
SBX=""
FAKE_ISSUE_ID="SEE-1676H"

cleanup() {
    if [ -n "$SBX" ] && [ -d "$SBX" ]; then
        rm -rf "$SBX"
    fi
}
trap cleanup EXIT
SBX=$(mktemp -d)
mkdir -p "$SBX/home" "$SBX/tmp"
if [ "${SEE1676H_KEEP:-}" = "1" ]; then
    trap - EXIT
    echo "SEE1676H: sandbox kept at $SBX"
fi

unset MULTICA_TASK_ID MULTICA_AGENT_ID MULTICA_WORKSPACE_ID MULTICA_HOME \
      MULTICA_BARE_REPOS_ROOT MULTICA_ISSUE_ID
export HOME="$SBX/home"
export TEMP="$SBX/tmp"
export TMPDIR="$SBX/tmp"
export GIT_CONFIG_SYSTEM=/dev/null
export GIT_CONFIG_GLOBAL="$SBX/home/.gitconfig"
git config --file "$GIT_CONFIG_GLOBAL" user.email "see1676h@test.local"
git config --file "$GIT_CONFIG_GLOBAL" user.name "SEE1676H"
export GIT_AUTHOR_NAME="SEE1676H" GIT_AUTHOR_EMAIL="see1676h@test.local"
export GIT_COMMITTER_NAME="SEE1676H" GIT_COMMITTER_EMAIL="see1676h@test.local"
export MULTICA_TASK_ID="task-see1676h" MULTICA_AGENT_ID="agent-see1676h"

# --- SEE-1686 S4: launch 解析库只认规范检出——规范检出根钉到沙箱夹具，套件
# 与机器解耦（CI/本机有无 ~/tools/godot-mcp 都不影响判定）。空 launch 目录下
# 具名工具缺失沿用钩子的 best-effort 静默跳过，stdout JSON 不受污染。
mkdir -p "$SBX/home/tools/godot-mcp/launch"
export GODOT_MCP_CANONICAL_ROOT="$SBX/home/tools/godot-mcp"

make_bare() {
    local name="$1"
    local bare="$CASE_REMOTES/$name.git"
    local seed="$SBX/seed-$CASE_TAG-$name"
    git init -q --bare -b master "$bare"
    git clone -q "$bare" "$seed"
    ( cd "$seed" \
        && echo "$name-base" > base.txt \
        && git add base.txt \
        && git commit -qm "seed $name" \
        && git push -q origin master )
    rm -rf "$seed"
}

write_resources() {
    local wd="$1" title="$2"; shift 2
    local json_repos="" name title_json=""
    for name in "$@"; do
        json_repos="${json_repos}{\"resource_type\":\"github_repo\",\"resource_ref\":{\"url\":\"$CASE_REMOTES/$name.git\"}},"
    done
    json_repos="${json_repos%,}"
    [ "$title" != "-" ] && title_json="\"project_title\":\"$title\","
    mkdir -p "$wd/.multica/project"
    printf '{%s"resources":[%s]}\n' "$title_json" "$json_repos" > "$wd/.multica/project/resources.json"
}

make_mock_multica() {
    local bindir="$1" state="$2" remotes="$3"
    mkdir -p "$bindir" "$state"
    cat > "$bindir/multica" <<EOF
#!/bin/bash
state="$state"
remotes="$remotes"
{ printf '%s\n' "\$*"; } >> "\$state/calls.log" 2>/dev/null || true
case "\$1 \$2" in
  "agent tasks")
    echo '[{"id":"task-see1676h","issue_id":"$FAKE_ISSUE_ID","status":"running"}]'
    exit 0 ;;
  "issue get")
    echo '{"identifier":"$FAKE_ISSUE_ID","id":"$FAKE_ISSUE_ID"}'
    exit 0 ;;
  "issue metadata")
    if [ "\$3" = "list" ]; then
      if [ -f "\$state/working_branch" ]; then
        printf '{"working_branch":"%s"}\n' "\$(cat "\$state/working_branch")"
      else
        echo '{}'
      fi
      exit 0
    fi
    if [ "\$3" = "set" ]; then
      key="" val="" prev=""
      for a in \${@:4}; do
        [ "\$prev" = "--key" ] && key="\$a"
        [ "\$prev" = "--value" ] && val="\$a"
        prev="\$a"
      done
      printf '%s=%s\n' "\$key" "\$val" >> "\$state/metadata-sets.log"
      exit 0
    fi
    exit 0 ;;
  "repo checkout")
    url="\$3"
    name="\$(basename "\$url" .git)"
    [ -d "\$PWD/\$name/.git" ] && exit 0
    rm -rf "\$PWD/\$name"
    git clone -q "\$remotes/\$name.git" "\$PWD/\$name"
    exit 0 ;;
  *)
    exit 0 ;;
esac
EOF
    chmod +x "$bindir/multica"
}

CASE_BIN="" CASE_STATE="" CASE_WD="" CASE_REMOTES="" CASE_TAG=""
new_case_env() {
    local case_name="$1"
    CASE_TAG="$case_name"
    CASE_BIN="$SBX/bin-$case_name"
    CASE_STATE="$SBX/state-$case_name"
    CASE_WD="$SBX/wd-$case_name"
    CASE_REMOTES="$SBX/remotes-$case_name"
    mkdir -p "$CASE_WD" "$CASE_REMOTES"
    make_mock_multica "$CASE_BIN" "$CASE_STATE" "$CASE_REMOTES"
}

run_hook() {
    local wd="$1"
    ( cd "$wd" && PATH="$CASE_BIN:$PATH" bash "$HOOK_SCRIPT" 2>&1 ) || true
}

get_hint() {
    echo "$1" | python3 -c "import sys,json; print(json.load(sys.stdin)['hookSpecificOutput']['additionalContext'])" 2>/dev/null || echo ""
}

ok()   { echo "  PASS"; PASS=$((PASS+1)); }
bad()  { echo "  FAIL: $1"; FAIL=$((FAIL+1)); }

assert_contains() {
    if echo "$1" | grep -qF -- "$2"; then ok; else bad "$3 (missing: $2)"; fi
}
assert_bare_has_branch() {
    if git --git-dir="$CASE_REMOTES/$1.git" rev-parse --verify --quiet "refs/heads/$2" > /dev/null; then ok
    else bad "$3 (branch $2 missing in $1 bare)"; fi
}
assert_bare_lacks_branch() {
    if git --git-dir="$CASE_REMOTES/$1.git" rev-parse --verify --quiet "refs/heads/$2" > /dev/null; then bad "$3 (unexpected branch $2 in $1 bare)"
    else ok; fi
}
assert_repo_checkout_count() {
    local got
    got=$(grep -cE "^repo checkout .*/$1\.git$" "$CASE_STATE/calls.log" 2>/dev/null || true)
    if [ "$got" = "$2" ]; then ok
    else bad "$3 (repo $1 checkout count $got, expected $2)"; fi
}

# First-run case: branch is created, so branch/align/hint all appear. The exact
# match MUST win over any prefix-shadow that precedes it in list order; every
# project repo is still checked out exactly once.
case_precedence_first_run() {
    local label="$1" title="$2" target="$3" shadow="$4"; shift 4
    echo "[H] $label → target=$target (prefix-shadow '$shadow' precedes it)"
    new_case_env "h-$CASE_TAG_SEQ"
    CASE_TAG_SEQ=$((CASE_TAG_SEQ+1))
    local name
    for name in "$@"; do make_bare "$name"; done
    write_resources "$CASE_WD" "$title" "$@"

    local out hint
    out=$(run_hook "$CASE_WD")
    hint=$(get_hint "$out")

    assert_contains "$hint" "cd 到 '$target'" "cd hint points at exact-equality target, not prefix shadow"
    assert_contains "$hint" "已自动创建共享分支 shared/$FAKE_ISSUE_ID" "creation hint names the working branch"
    assert_bare_has_branch "$target" "shared/$FAKE_ISSUE_ID" "working branch pushed to exact-equality target bare"
    assert_bare_lacks_branch "$shadow" "shared/$FAKE_ISSUE_ID" "no working branch in prefix-shadow bare"
    for name in "$@"; do
        [ "$name" = "$target" ] && continue
        [ "$name" = "$shadow" ] && continue
        assert_bare_lacks_branch "$name" "shared/$FAKE_ISSUE_ID" "no working branch in non-target bare ($name)"
    done
    assert_contains "$(cat "$CASE_STATE/metadata-sets.log" 2>/dev/null)" \
        "working_branch=shared/$FAKE_ISSUE_ID" "metadata records working branch"
    for name in "$@"; do
        assert_repo_checkout_count "$name" 1 "every project repo checked out once ($name)"
    done
    echo ""
}

echo "=============================================="
echo "SEE-1676 hardener: decision precedence (equality → prefix → first)"
echo "=============================================="

CASE_TAG_SEQ=0
case_precedence_first_run \
    "single prefix shadow before exact match" \
    "dev-forge" "dev-forge" "dev-forge-client" \
    dev-forge-client dev-forge godot-mcp

case_precedence_first_run \
    "two prefix shadows before exact match at index 2" \
    "godot-mcp" "godot-mcp" "godot-mcp-extra" \
    godot-mcp-extra godot-mcp-tools godot-mcp dev-forge

# --- SEE-1686 S4: 规范检出缺失时 stderr 有告警、stdout JSON 仍可解析。
# （夹具根指向不存在路径 = 「规范检出被删除」形态；单流取证不经 run_hook 合流。）
echo "[S4H] canonical missing → stderr warning, stdout JSON still parseable"
new_case_env "h-s4-canonical-missing"
CASE_TAG_SEQ=$((CASE_TAG_SEQ+1))
make_bare dev-forge > /dev/null
write_resources "$CASE_WD" "dev-forge" dev-forge

ERRLOG="$CASE_STATE/hook-stderr.log"
out=$( cd "$CASE_WD" && GODOT_MCP_CANONICAL_ROOT="$CASE_STATE/no-such-canonical" \
    PATH="$CASE_BIN:$PATH" bash "$HOOK_SCRIPT" 2>"$ERRLOG" || true )
hint=$(get_hint "$out")

assert_contains "$(cat "$ERRLOG" 2>/dev/null)" "规范检出缺失" \
    "stderr carries canonical-missing warning when canonical absent"
assert_contains "$hint" "cd 到 'dev-forge'" \
    "stdout JSON still parseable (hint intact) despite the stderr warning"
echo ""

echo "=============================================="
echo "Results: $PASS passed, $FAIL failed"
echo "=============================================="

if [ "$FAIL" -gt 0 ]; then
    exit 1
fi
