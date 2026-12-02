#!/bin/bash
# SEE-1676 behavior tests: SessionStart repo-checkout.sh is project-driven.
#
# Covers the SEE-1676 decision matrix (§SPEC-001/002/003/004/008 affected surface):
#   - target repo = project's own repo (equality → prefix → first github_repo,
#     multi-hit takes list-order first) shared by branch creation, alignment,
#     and the cd hint — including prefix hits where the target is NOT first
#   - every project repo is checked out exactly once per round: per-repo
#     `multica repo checkout` counts equal the github_repo resource count
#     (first-run matrix, align-only later run: zero, degraded rounds: by round)
#   - no target (missing/empty/no-github_repo/unparseable resources.json, python
#     unavailable) → zero checkout, zero branch creation, zero metadata writes,
#     existing directories byte-identical, one honest no-checkout hint
#   - a corrupted target shell is re-materialized at Step 1 (Step 3 NOT reached;
#     branch/align/hint still land on the target, never the last repo)
#   - a FAILED first checkout of the target (§SPEC-004b) reaches Step 3 retry;
#     branch creation, alignment, and the hint land on the target repo
#
# Fixture remotes are LOCAL bare repos only; every checkout/push in these tests
# lands on them. Behavioral assertions only; each case is self-contained.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOOK_SCRIPT="$SCRIPT_DIR/../claude-hooks/scripts/repo-checkout.sh"

PASS=0
FAIL=0
SBX=""
FAKE_ISSUE_ID="SEE-1676T"

cleanup() {
    if [ -n "$SBX" ] && [ -d "$SBX" ]; then
        rm -rf "$SBX"
    fi
}
trap cleanup EXIT
SBX=$(mktemp -d)
mkdir -p "$SBX/home" "$SBX/tmp"
if [ "${SEE1676_KEEP:-}" = "1" ]; then
    trap - EXIT
    echo "SEE1676: sandbox kept at $SBX"
fi

# --- Hermetic session context: sandboxed HOME/TEMP, stripped host session
# vars, fixed git identity, fixed multica session inputs (consumed by the mock).
unset MULTICA_TASK_ID MULTICA_AGENT_ID MULTICA_WORKSPACE_ID MULTICA_HOME \
      MULTICA_BARE_REPOS_ROOT MULTICA_ISSUE_ID
export HOME="$SBX/home"
export TEMP="$SBX/tmp"
export TMPDIR="$SBX/tmp"
export GIT_CONFIG_SYSTEM=/dev/null
export GIT_CONFIG_GLOBAL="$SBX/home/.gitconfig"
git config --file "$GIT_CONFIG_GLOBAL" user.email "see1676@test.local"
git config --file "$GIT_CONFIG_GLOBAL" user.name "SEE1676"
export GIT_AUTHOR_NAME="SEE1676" GIT_AUTHOR_EMAIL="see1676@test.local"
export GIT_COMMITTER_NAME="SEE1676" GIT_COMMITTER_EMAIL="see1676@test.local"
export MULTICA_TASK_ID="task-see1676" MULTICA_AGENT_ID="agent-see1676"

# --- SEE-1686 S4: launch 解析库只认规范检出——规范检出根钉到沙箱夹具，套件
# 与机器解耦（CI/本机有无 ~/tools/godot-mcp 都不影响判定）。空 launch 目录下
# 具名工具缺失沿用钩子的 best-effort 静默跳过，stdout JSON 不受污染。
mkdir -p "$SBX/home/tools/godot-mcp/launch"
export GODOT_MCP_CANONICAL_ROOT="$SBX/home/tools/godot-mcp"

# --- Local bare remote, seeded with one commit on master (per-case remotes
# root keeps cases isolated: no branch pushed in one case leaks into another) ---
make_bare() {
    local name="$1"
    local bare="$CASE_REMOTES/$name.git"
    local seed="$SBX/seed-$name"
    git init -q --bare -b master "$bare"
    git clone -q "$bare" "$seed"
    ( cd "$seed" \
        && echo "$name-base" > base.txt \
        && git add base.txt \
        && git commit -qm "seed $name" \
        && git push -q origin master )
    rm -rf "$seed"
    printf '%s\n' "$bare"
}

# --- resources.json writer: title "-" omits project_title; names stay in order ---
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

# --- Mock multica: logs every invocation, serves the metadata/issue contract,
# and materializes `repo checkout` as a real clone from the local bare fixture.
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
    echo '[{"id":"task-see1676","issue_id":"$FAKE_ISSUE_ID","status":"running"}]'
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
    ff="\$state/fail-first-\$name"
    if [ -f "\$ff" ]; then
      left="\$(cat "\$ff")"
      case "\$left" in ''|*[!0-9]*) left=0 ;; esac
      if [ "\$left" -gt 0 ]; then
        printf '%s\n' "\$((left - 1))" > "\$ff"
        exit 1
      fi
    fi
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

# --- Per-case fixture environment ---
CASE_BIN="" CASE_STATE="" CASE_WD="" CASE_REMOTES=""
new_case_env() {
    local case_name="$1"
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

# --- Assertion helpers (increment PASS/FAIL; each prints its own verdict) ---
ok()   { echo "  PASS"; PASS=$((PASS+1)); }
bad()  { echo "  FAIL: $1"; FAIL=$((FAIL+1)); }

assert_contains() {  # $1 haystack $2 needle $3 label
    if echo "$1" | grep -qF -- "$2"; then ok; else bad "$3 (missing: $2)"; fi
}
assert_lacks() {  # $1 haystack $2 needle $3 label
    if echo "$1" | grep -qF -- "$2"; then bad "$3 (unexpected: $2)"; else ok; fi
}
assert_bare_has_branch() {  # $1 repo name $2 branch $3 label
    if git --git-dir="$CASE_REMOTES/$1.git" rev-parse --verify --quiet "refs/heads/$2" > /dev/null; then ok
    else bad "$3 (branch $2 missing in $1 bare)"; fi
}
assert_bare_lacks_branch() {  # $1 repo name $2 branch $3 label
    if git --git-dir="$CASE_REMOTES/$1.git" rev-parse --verify --quiet "refs/heads/$2" > /dev/null; then bad "$3 (unexpected branch $2 in $1 bare)"
    else ok; fi
}
assert_zero_multica_calls() {  # $1 label
    if [ ! -s "$CASE_STATE/calls.log" ]; then ok
    else bad "$1 (multica was invoked: $(tr '\n' ';' < "$CASE_STATE/calls.log"))"; fi
}
assert_zero_metadata_writes() {  # $1 label
    if [ ! -s "$CASE_STATE/metadata-sets.log" ]; then ok
    else bad "$1 (metadata writes: $(tr '\n' ';' < "$CASE_STATE/metadata-sets.log"))"; fi
}
set_up_fail_first() {  # $1 repo name $2 rounds — mock fails this repo's first N checkouts
    printf '%s\n' "$2" > "$CASE_STATE/fail-first-$1"
}
assert_repo_checkout_count() {  # $1 repo name $2 expected count $3 label
    local got
    got=$(grep -cE "^repo checkout .*/$1\.git$" "$CASE_STATE/calls.log" 2>/dev/null || true)
    if [ "$got" = "$2" ]; then ok
    else bad "$3 (repo $1 checkout count $got, expected $2)"; fi
}
snapshot_tree() {  # $1 dir → stdin hash of names+content
    find "$1" -mindepth 1 | sort | while IFS= read -r p; do
        if [ -f "$p" ]; then printf 'F %s %s\n' "${p#"$1"}" "$(md5sum "$p" | cut -d' ' -f1)"
        else printf 'D %s\n' "${p#"$1"}"; fi
    done | md5sum | cut -d' ' -f1
}
seed_plain_repos() {  # $1 wd — three plain repo dirs with one commit each
    local wd="$1" name
    for name in alpha-repo beta-repo gamma-repo; do
        git init -q "$wd/$name"
        ( cd "$wd/$name" && echo "$name" > f.txt && git add f.txt && git commit -qm init )
    done
}

echo "=============================================="
echo "SEE-1676 QA: repo-checkout.sh project-driven checkout"
echo "=============================================="

# ------------------------------------------------------------
# Suite M: target-repo decision matrix (first run = branch creation)
# ------------------------------------------------------------

case_matrix_first_run() {
    local label="$1" title="$2" target="$3"; shift 3
    echo "[M] $label → target=$target (first run)"
    new_case_env "m-$target-$RANDOM$RANDOM"
    local name
    for name in "$@"; do make_bare "$name" > /dev/null; done
    write_resources "$CASE_WD" "$title" "$@"

    local out hint
    out=$(run_hook "$CASE_WD")
    hint=$(get_hint "$out")

    assert_contains "$hint" "cd 到 '$target'" "cd hint points at target repo"
    assert_contains "$hint" "已自动创建共享分支 shared/$FAKE_ISSUE_ID" "creation hint names the working branch"
    assert_bare_has_branch "$target" "shared/$FAKE_ISSUE_ID" "working branch pushed to target bare"
    for name in "$@"; do
        [ "$name" = "$target" ] && continue
        assert_bare_lacks_branch "$name" "shared/$FAKE_ISSUE_ID" "no working branch in non-target bare ($name)"
    done
    assert_contains "$(cat "$CASE_STATE/metadata-sets.log" 2>/dev/null)" \
        "working_branch=shared/$FAKE_ISSUE_ID" "metadata records working branch"
    for name in "$@"; do
        assert_repo_checkout_count "$name" 1 "every project repo checked out once ($name)"
    done
    echo ""
}

case_matrix_first_run "dev-forge order: dev-forge,godot-mcp,godot-qa-toolkit (equality hit first)" \
    "dev-forge" "dev-forge" dev-forge godot-mcp godot-qa-toolkit
case_matrix_first_run "godot-mcp order: godot-mcp,godot-qa-toolkit,dev-forge (equality hit first)" \
    "godot-mcp" "godot-mcp" godot-mcp godot-qa-toolkit dev-forge
case_matrix_first_run "gqt order: godot-qa-toolkit,godot-mcp,dev-forge (equality hit first)" \
    "godot-qa-toolkit" "godot-qa-toolkit" godot-qa-toolkit godot-mcp dev-forge
case_matrix_first_run "KOL four-repo: KingOfLikes-Godot,godot-mcp,godot-qa-toolkit,dev-forge (prefix hit)" \
    "KingOfLikes" "KingOfLikes-Godot" KingOfLikes-Godot godot-mcp godot-qa-toolkit dev-forge
case_matrix_first_run "prefix hit NOT first: godot-mcp,KingOfLikes-Godot,godot-qa-toolkit with title KingOfLikes" \
    "KingOfLikes" "KingOfLikes-Godot" godot-mcp KingOfLikes-Godot godot-qa-toolkit
case_matrix_first_run "multi-hit same tier takes list-order first: dev-alpha,dev-beta,gamma-multi with title dev" \
    "dev" "dev-alpha" dev-alpha dev-beta gamma-multi
case_matrix_first_run "single-repo project (only github_repo)" \
    "-" "solo-repo" solo-repo
case_matrix_first_run "equality hit NOT first: godot-mcp,dev-forge,godot-qa-toolkit with title dev-forge" \
    "dev-forge" "dev-forge" godot-mcp dev-forge godot-qa-toolkit
case_matrix_first_run "no project_title → first github_repo" \
    "-" "alpha-order" alpha-order beta-order gamma-order

# ------------------------------------------------------------
# Suite L: later run — align only, zero new pushes, zero metadata writes
# ------------------------------------------------------------

echo "[L] later run: working_branch already set → align target only"
new_case_env "l-align"
make_bare dev-forge > /dev/null; make_bare godot-mcp > /dev/null; make_bare godot-qa-toolkit > /dev/null
write_resources "$CASE_WD" "dev-forge" dev-forge godot-mcp godot-qa-toolkit
# Seed the working branch on the target bare and pre-clone the target into the
# workdir on a local branch already tracking origin/<wb> (production KEPT form).
git clone -q "$CASE_REMOTES/dev-forge.git" "$SBX/seed-wb"
( cd "$SBX/seed-wb" \
    && git push -q origin "master:refs/heads/shared/$FAKE_ISSUE_ID" \
    && rm -rf "$SBX/seed-wb" )
git clone -q "$CASE_REMOTES/dev-forge.git" "$CASE_WD/dev-forge"
( cd "$CASE_WD/dev-forge" && git checkout -q -b agent/see1676 "origin/shared/$FAKE_ISSUE_ID" )
printf 'shared/%s\n' "$FAKE_ISSUE_ID" > "$CASE_STATE/working_branch"
local_before=$(git --git-dir="$CASE_REMOTES/dev-forge.git" for-each-ref --format='%(refname) %(objectname)' | sort | md5sum | cut -d' ' -f1)
mcp_before=$(git --git-dir="$CASE_REMOTES/godot-mcp.git" for-each-ref --format='%(refname)' | sort | md5sum | cut -d' ' -f1)
gqt_before=$(git --git-dir="$CASE_REMOTES/godot-qa-toolkit.git" for-each-ref --format='%(refname)' | sort | md5sum | cut -d' ' -f1)

out=$(run_hook "$CASE_WD")
hint=$(get_hint "$out")

assert_contains "$hint" "已成功将本 issue 的 working branch checkout 到 shared/$FAKE_ISSUE_ID" "align success hint"
assert_contains "$hint" "cd 到 'dev-forge'" "cd hint points at target repo"
if [ "$(git --git-dir="$CASE_REMOTES/dev-forge.git" for-each-ref --format='%(refname) %(objectname)' | sort | md5sum | cut -d' ' -f1)" = "$local_before" ]; then ok
else bad "target bare refs unchanged (no new pushes)"; fi
if [ "$(git --git-dir="$CASE_REMOTES/godot-mcp.git" for-each-ref --format='%(refname)' | sort | md5sum | cut -d' ' -f1)" = "$mcp_before" ]; then ok
else bad "godot-mcp bare refs unchanged"; fi
if [ "$(git --git-dir="$CASE_REMOTES/godot-qa-toolkit.git" for-each-ref --format='%(refname)' | sort | md5sum | cut -d' ' -f1)" = "$gqt_before" ]; then ok
else bad "godot-qa-toolkit bare refs unchanged"; fi
assert_zero_metadata_writes "align path writes no metadata"
assert_repo_checkout_count "dev-forge" 0 "align-only run checks out target zero times (dev-forge)"
assert_repo_checkout_count "godot-mcp" 0 "align-only run checks out godot-mcp zero times"
assert_repo_checkout_count "godot-qa-toolkit" 0 "align-only run checks out godot-qa-toolkit zero times"
echo ""

# ------------------------------------------------------------
# Suite N: no target → zero checkout / zero branch / zero metadata,
# existing directories byte-identical, one honest hint
# ------------------------------------------------------------

run_no_target_case() {
    local case_name="$1" resources_setup="$2" label="$3"
    echo "[N] $case_name: $label"
    new_case_env "n-$case_name"
    seed_plain_repos "$CASE_WD"
    "$resources_setup"
    local before
    before=$(snapshot_tree "$CASE_WD")

    local out hint
    out=$(run_hook "$CASE_WD")
    hint=$(get_hint "$out")

    assert_contains "$hint" "未检出" "honest no-checkout hint present"
    assert_lacks "$hint" "cd 到" "no cd guidance in no-target hint"
    assert_lacks "$hint" "自动检出" "no checkout-success claim"
    assert_zero_multica_calls "no multica invocation at all"
    assert_zero_metadata_writes "no metadata writes"
    if [ "$(snapshot_tree "$CASE_WD")" = "$before" ]; then ok
    else bad "existing directories byte-identical"; fi
    echo ""
}

setup_no_resources_file() { :; }
setup_empty_resources() { write_resources "$CASE_WD" "-" ; }          # {"resources":[]}
setup_no_github_repo() {
    mkdir -p "$CASE_WD/.multica/project"
    printf '{"project_title":"alpha-repo","resources":[{"resource_type":"web_link","resource_ref":{"url":"https://example.invalid"}}]}\n' \
        > "$CASE_WD/.multica/project/resources.json"
}
setup_unparseable_resources() {
    mkdir -p "$CASE_WD/.multica/project"
    printf 'not-json{{{\n' > "$CASE_WD/.multica/project/resources.json"
}
setup_python_unavailable() {
    write_resources "$CASE_WD" "alpha-repo" alpha-repo beta-repo gamma-repo
    printf '#!/bin/bash\nexit 127\n' > "$CASE_BIN/python3"
    printf '#!/bin/bash\nexit 127\n' > "$CASE_BIN/python"
    chmod +x "$CASE_BIN/python3" "$CASE_BIN/python"
}

run_no_target_case "missing-file" setup_no_resources_file "no resources.json"
run_no_target_case "empty-resources" setup_empty_resources "empty resources array"
run_no_target_case "no-github-repo" setup_no_github_repo "resources without github_repo entries"
run_no_target_case "unparseable" setup_unparseable_resources "unparseable resources.json"
run_no_target_case "python-unavailable" setup_python_unavailable "python unusable"

# ------------------------------------------------------------
# Suite R: degraded paths keep pointing at the target repo (never the last).
# R1 — corrupted target SHELL: Step 1's checkout re-materializes it (mock clone
#      semantics), so the run recovers WITHOUT reaching Step 3; branch creation,
#      alignment, and the cd hint must still land on the target.
# R2 — §SPEC-004b: the target's FIRST checkout genuinely fails (mock fail-first),
#      integrity still fails at Step 2, and the run DOES reach the Step 3 retry;
#      per-repo checkout counts are one per round (2 for every repo).
# ------------------------------------------------------------

echo "[R1] corrupted target shell recovered at Step 1 (Step 3 NOT reached)"
new_case_env "r1-corrupt-shell"
make_bare dev-forge > /dev/null; make_bare godot-mcp > /dev/null; make_bare godot-qa-toolkit > /dev/null
write_resources "$CASE_WD" "dev-forge" dev-forge godot-mcp godot-qa-toolkit
mkdir -p "$CASE_WD/dev-forge"   # corrupt shell: no .git

out=$(run_hook "$CASE_WD")
hint=$(get_hint "$out")

assert_contains "$hint" "cd 到 'dev-forge'" "cd hint points at target repo"
assert_contains "$hint" "已自动创建共享分支 shared/$FAKE_ISSUE_ID" "creation hint names the working branch"
assert_bare_has_branch "dev-forge" "shared/$FAKE_ISSUE_ID" "working branch pushed to target bare"
assert_bare_lacks_branch "godot-qa-toolkit" "shared/$FAKE_ISSUE_ID" "no working branch in last-repo bare (old bug)"
assert_bare_lacks_branch "godot-mcp" "shared/$FAKE_ISSUE_ID" "no working branch in middle-repo bare"
assert_contains "$(cat "$CASE_STATE/metadata-sets.log" 2>/dev/null)" \
    "working_branch=shared/$FAKE_ISSUE_ID" "metadata records working branch"
assert_repo_checkout_count "dev-forge" 1 "corrupt target recovered within the single round (dev-forge)"
assert_repo_checkout_count "godot-mcp" 1 "single-round checkout count (godot-mcp)"
assert_repo_checkout_count "godot-qa-toolkit" 1 "single-round checkout count (godot-qa-toolkit)"
echo ""

echo "[R2] target's first checkout fails → Step 3 retry; branch/align/hint stay on target"
new_case_env "r2-step3-retry"
make_bare dev-forge > /dev/null; make_bare godot-mcp > /dev/null; make_bare godot-qa-toolkit > /dev/null
write_resources "$CASE_WD" "dev-forge" dev-forge godot-mcp godot-qa-toolkit
set_up_fail_first dev-forge 1   # round 1 fails for the target; round 2 succeeds

out=$(run_hook "$CASE_WD")
hint=$(get_hint "$out")

assert_contains "$hint" "cd 到 'dev-forge'" "cd hint points at target repo after Step 3 retry"
assert_contains "$hint" "已自动创建共享分支 shared/$FAKE_ISSUE_ID" "creation hint names the working branch"
assert_bare_has_branch "dev-forge" "shared/$FAKE_ISSUE_ID" "working branch pushed to target bare after retry"
assert_bare_lacks_branch "godot-qa-toolkit" "shared/$FAKE_ISSUE_ID" "no working branch in last-repo bare (old bug)"
assert_bare_lacks_branch "godot-mcp" "shared/$FAKE_ISSUE_ID" "no working branch in middle-repo bare"
assert_contains "$(cat "$CASE_STATE/metadata-sets.log" 2>/dev/null)" \
    "working_branch=shared/$FAKE_ISSUE_ID" "metadata records working branch"
assert_repo_checkout_count "dev-forge" 2 "Step 3 retry re-checks-out target (dev-forge: 2 rounds)"
assert_repo_checkout_count "godot-mcp" 2 "Step 3 retry re-checks-out every repo (godot-mcp: 2 rounds)"
assert_repo_checkout_count "godot-qa-toolkit" 2 "Step 3 retry re-checks-out every repo (godot-qa-toolkit: 2 rounds)"
if [ -e "$CASE_WD/dev-forge/.git" ]; then ok; else bad "target repo materialized after retry"; fi
echo ""

# ------------------------------------------------------------
# Suite S4 (SEE-1686): 解析库 stderr 告警与 stdout JSON 的流分离——规范检出
# 缺失（夹具根指向不存在路径）时 stderr 有告警，stdout 的 SessionStart
# JSON 仍可解析、hint 完好（run_hook 合流形态之外的单流取证）。
# 共享实现见 tests/lib/see1686_s4_stream_separation.sh（两棵 see1676 套件同源）。
# ------------------------------------------------------------

echo "[S4] canonical missing → stderr warning, stdout JSON still parseable"
# shellcheck source=lib/see1686_s4_stream_separation.sh
. "$SCRIPT_DIR/lib/see1686_s4_stream_separation.sh"
assert_s4_canonical_missing_stream_separation "s4-canonical-missing"
echo ""

# ------------------------------------------------------------
# Suite S4L (SEE-1686): repo-checkout 的两个解析调用点经解析库只认规范检出。
#   1) prepare-worktree.sh：规范检出里的工具被实际执行；失败提示指向规范检出。
#   2) mcp-assert-registration.sh：早期完整性路径上规范检出里的工具被实际执行。
# 取证方式：夹具在规范检出里放同名工具、断言其被调用（行为断言，不动产品码）。
# ------------------------------------------------------------

echo "[S4P] repo-checkout executes canonical prepare-worktree.sh; failure hint points at canonical"
new_case_env "s4-prepare-callsite"
make_bare dev-forge > /dev/null
write_resources "$CASE_WD" "dev-forge" dev-forge
cat > "$GODOT_MCP_CANONICAL_ROOT/launch/prepare-worktree.sh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$PWD" >> "$PREPARE_INVOKED_LOG"
exit 1
EOF
chmod +x "$GODOT_MCP_CANONICAL_ROOT/launch/prepare-worktree.sh"
export PREPARE_INVOKED_LOG="$CASE_STATE/prepare-invoked.log"
export MULTICA_AGENT_NAME="FixtureAgent"
out=$(run_hook "$CASE_WD")
unset MULTICA_AGENT_NAME
assert_contains "$(cat "$PREPARE_INVOKED_LOG" 2>/dev/null)" "$CASE_WD/dev-forge" \
    "canonical prepare-worktree.sh executed on the checkout worktree"
assert_contains "$out" "~/tools/godot-mcp/launch/prepare-worktree.sh" \
    "prepare-worktree failure hint points at the canonical checkout"
assert_lacks "$out" "addons/godot_mcp/launch/prepare-worktree.sh" \
    "prepare-worktree failure hint does not point at the submodule copy"
echo ""

echo "[S4A] repo-checkout executes canonical mcp-assert-registration.sh on the early integrity path"
new_case_env "s4-assert-callsite"
# 该 case 要抵达「检出已就位」的早期完整性路径——mcp-assert-registration.sh 的
# 调用点就在那里。该路径之前的共享分支对齐分支在成功时自行 exit 0，故此处把
# issue 解析做成不可解析（mock agent tasks 返回空数组），让对齐分支直接返回，
# 钩子才会走到该调用点。
cat > "$CASE_BIN/multica" <<'EOF'
#!/bin/bash
case "$1 $2" in
  "agent tasks") echo '[]'; exit 0 ;;
  *) exit 0 ;;
esac
EOF
chmod +x "$CASE_BIN/multica"
make_bare dev-forge > /dev/null
write_resources "$CASE_WD" "dev-forge" dev-forge
git clone -q "$CASE_REMOTES/dev-forge.git" "$CASE_WD/dev-forge"
cat > "$GODOT_MCP_CANONICAL_ROOT/launch/mcp-assert-registration.sh" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$0" >> "$CASE_STATE/assert-invoked.log"
EOF
chmod +x "$GODOT_MCP_CANONICAL_ROOT/launch/mcp-assert-registration.sh"
out=$(run_hook "$CASE_WD")
assert_contains "$(cat "$CASE_STATE/assert-invoked.log" 2>/dev/null)" \
    "$GODOT_MCP_CANONICAL_ROOT/launch/mcp-assert-registration.sh" \
    "canonical mcp-assert-registration.sh executed on the early integrity path"
echo ""

echo "=============================================="
echo "Results: $PASS passed, $FAIL failed"
echo "=============================================="

if [ "$FAIL" -gt 0 ]; then
    exit 1
fi
