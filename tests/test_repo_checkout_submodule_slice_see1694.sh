#!/bin/bash
# SEE-1694 §SPEC-112: session hook must survive the gitlink→vendor-slice switch
# without leaving garbage.
#   A) materialized gitlink worktree aligned to a slice-form target:
#      HEAD moves, no .git pointer remains, porcelain clean under the dir.
#   B) manual `git reset --hard` garbage state (HEAD already slice-form, old
#      child worktree still on disk): the hook cleans the residue on re-align.
#   C) old-baseline gitlink target: content is still materialized as before.
#
# Run: bash tests/test_repo_checkout_submodule_slice_see1694.sh

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$SCRIPT_DIR/.."
TMPDIR=""
PASS=0
FAIL=0

cleanup() {
    [ -n "$TMPDIR" ] && [ -d "$TMPDIR" ] && rm -rf "$TMPDIR"
}
trap cleanup EXIT

fail() { echo "  FAIL: $1"; FAIL=$((FAIL+1)); }
pass() { echo "  PASS: $1"; PASS=$((PASS+1)); }

gq() { git -c protocol.file.allow=always "$@"; }

SUB_PATH="addons/godot_mcp"

# Extract the align helpers + ensure/cleanup functions from repo-checkout.sh
# (same boundary as the SEE-1268 submodule suite).
extract_helper_lib() {
    local src="$REPO_ROOT/claude-hooks/scripts/repo-checkout.sh"
    local out_file="$1"
    local end_line
    end_line=$(grep -n '^try_auto_create_shared_branch()' "$src" | head -1 | cut -d: -f1)
    [ -n "$end_line" ] || { echo "ERROR: cannot locate lib boundary" >&2; return 1; }
    sed -n "15,$((end_line - 1))p" "$src" > "$out_file"
    local early_start early_end
    early_start=$(grep -n '^maybe_early_exit_if_aligned()' "$src" | head -1 | cut -d: -f1)
    early_end=$(grep -n '^# --- Determine expected repo directory ---' "$src" | head -1 | cut -d: -f1)
    if [ -n "$early_start" ] && [ -n "$early_end" ]; then
        sed -n "${early_start},$((early_end - 1))p" "$src" >> "$out_file"
    fi
}

# Fixture: child bare repo + parent bare origin with a gitlink commit on
# master. Returns the parent work clone (materialized at the gitlink commit).
build_fixture() {
    local root="$1"
    mkdir -p "$root/work"
    local sub_origin="$root/child.git"
    git init --bare --quiet "$sub_origin"
    local child_seed="$root/child-seed"
    mkdir -p "$child_seed"
    cd "$child_seed" || return 1
    git init -q -b master
    git config user.email "qa@kol.test"; git config user.name "QA"
    printf '[plugin]\nname="godot_mcp"\n' > plugin.cfg
    printf '@tool\nextends EditorPlugin\n' > plugin.gd
    git add . && git commit -qm "child v1"
    git remote add origin "$sub_origin"
    gq push -q origin master

    local remote="$root/origin.git"
    git init --bare --quiet "$remote"
    local work="$root/work/KingOfLikes-Godot"
    git init -q -b master "$work"
    cd "$work" || return 1
    git config user.email "qa@kol.test"; git config user.name "QA"
    echo "parent" > README.md
    git add README.md && git commit -qm "base"
    gq submodule add "$sub_origin" "$SUB_PATH" >/dev/null 2>&1
    git commit -qm "add submodule"
    git remote add origin "$remote"
    gq push -q origin master
    gq submodule update --init --recursive >/dev/null 2>&1
    echo "$work"
}

# Commit the vendor-slice form (submodule replaced by identical regular files,
# .gitmodules removed) on top of the gitlink commit. Callers push explicitly.
commit_slice_form() {
    local work="$1"
    cd "$work" || return 1
    git rm -r --cached "$SUB_PATH" >/dev/null
    git rm .gitmodules >/dev/null
    rm -rf "$SUB_PATH"
    mkdir -p "$SUB_PATH"
    printf '[plugin]\nname="godot_mcp"\n' > "$SUB_PATH/plugin.cfg"
    printf '@tool\nextends EditorPlugin\n' > "$SUB_PATH/plugin.gd"
    git add "$SUB_PATH"
    git commit -qm "switch: vendor slice replaces gitlink"
}

run_align() {
    local helper_lib="$1" work="$2" wb="$3"
    (
        export GIT_CONFIG_COUNT=1
        export GIT_CONFIG_KEY_0=protocol.file.allow
        export GIT_CONFIG_VALUE_0=always
        source "$helper_lib"
        cd "$work" || exit 1
        align_agent_branch_to_working_branch "$work" "$wb" "SUCCESS" "REBASE_FAIL"
    ) 2>&1
}

TMPDIR=$(mktemp -d)
HELPER_LIB="$TMPDIR/helper-lib.sh"
extract_helper_lib "$HELPER_LIB" || { echo "FATAL: lib extraction failed"; exit 1; }

echo "=== A) materialized gitlink worktree aligned to slice-form target ==="
WORK_A=$(build_fixture "$TMPDIR/a") || exit 1
cd "$WORK_A" || exit 1
git checkout -qb shared/qa1694
# Publish the switch commit on the shared branch the align targets (its parent
# is origin/master, so §B auto-rebase stays a no-op).
commit_slice_form "$WORK_A"
SLICE_SHA=$(git rev-parse HEAD)
gq push -q origin HEAD:shared/qa1694
# Re-materialize the pre-switch gitlink form locally and put the branch back.
git reset -q --hard HEAD~1
git checkout -q -B shared/qa1694 HEAD
gq submodule update --init --recursive >/dev/null 2>&1
[ -e "$WORK_A/$SUB_PATH/.git" ] && pass "A: precondition materialized" \
                             || fail "A: precondition not materialized"
OUT_A=$(run_align "$HELPER_LIB" "$WORK_A" "shared/qa1694")
RC_A=$?
[ "$RC_A" = "0" ] && pass "A: align rc=0" || fail "A: align rc=$RC_A"
[ "$(git rev-parse HEAD)" = "$SLICE_SHA" ] && pass "A: HEAD reached slice target" \
                                          || fail "A: HEAD did not reach slice target"
[ -z "$(find "$WORK_A/$SUB_PATH" -name .git 2>/dev/null)" ] && pass "A: no .git pointer left" \
                                                          || fail "A: .git pointer remains"
[ -z "$(git -C "$WORK_A" status --porcelain -- "$SUB_PATH")" ] && pass "A: porcelain clean under dir" \
                                                              || fail "A: porcelain dirty under dir"

echo "=== A2) child worktree with local edits is yielded before the switch ==="
WORK_A2=$(build_fixture "$TMPDIR/a2") || exit 1
cd "$WORK_A2" || exit 1
git checkout -qb shared/qa1694
commit_slice_form "$WORK_A2"
gq push -q origin HEAD:shared/qa1694
git reset -q --hard HEAD~1
git checkout -q -B shared/qa1694 HEAD
gq submodule update --init --recursive >/dev/null 2>&1
# Local child edit: without the pre-reset yield the parent reset keeps these
# bytes and the slice porcelain ends up dirty.
echo "local-edit" >> "$WORK_A2/$SUB_PATH/plugin.cfg"
OUT_A2=$(run_align "$HELPER_LIB" "$WORK_A2" "shared/qa1694")
RC_A2=$?
[ "$RC_A2" = "0" ] && pass "A2: align rc=0" || fail "A2: align rc=$RC_A2"
[ -z "$(git -C "$WORK_A2" status --porcelain -- "$SUB_PATH")" ] && pass "A2: porcelain clean after yield" \
                                                               || fail "A2: porcelain dirty after align"
grep -q "local-edit" "$WORK_A2/$SUB_PATH/plugin.cfg" && fail "A2: child edit survived the switch" \
                                                     || pass "A2: child edit discarded by the yield"

echo "=== B) manual reset --hard garbage state cleaned by the hook ==="
WORK_B=$(build_fixture "$TMPDIR/b") || exit 1
cd "$WORK_B" || exit 1
git checkout -qb shared/qa1694
commit_slice_form "$WORK_B"
gq push -q origin HEAD:shared/qa1694
# Manual (unguarded) reset leaves the old child worktree as residue.
gq fetch -q origin
git reset -q --hard origin/shared/qa1694
# The documented garbage shape (analysis notes): a .git pointer file plus
# untracked leftovers from the old child worktree.
if [ ! -e "$WORK_B/$SUB_PATH/.git" ]; then
    printf 'gitdir: %s\n' "$WORK_B/.git/modules/$SUB_PATH" > "$WORK_B/$SUB_PATH/.git"
    echo "stale_child_content = 1" > "$WORK_B/$SUB_PATH/stale_leftover.py"
fi
[ -e "$WORK_B/$SUB_PATH/.git" ] && pass "B: precondition residue has .git pointer" \
                              || fail "B: precondition residue missing"
OUT_B=$(run_align "$HELPER_LIB" "$WORK_B" "shared/qa1694")
RC_B=$?
[ "$RC_B" = "0" ] && pass "B: align rc=0" || fail "B: align rc=$RC_B"
[ -z "$(find "$WORK_B/$SUB_PATH" -name .git 2>/dev/null)" ] && pass "B: residue .git pointer cleaned" \
                                                          || fail "B: .git pointer remains"
[ -z "$(git -C "$WORK_B" status --porcelain -- "$SUB_PATH")" ] && pass "B: porcelain clean under dir" \
                                                              || fail "B: porcelain dirty under dir"

echo "=== C) old-baseline gitlink target still materializes ==="
WORK_C=$(build_fixture "$TMPDIR/c") || exit 1
cd "$WORK_C" || exit 1
git checkout -qb shared/qa1694
gq push -q origin shared/qa1694
# Simulate the platform checkout gap: gitlink present, child content missing.
gq submodule deinit -f "$SUB_PATH" >/dev/null 2>&1
rm -rf "$WORK_C/$SUB_PATH" "$WORK_C/.git/modules/$SUB_PATH"
OUT_C=$(run_align "$HELPER_LIB" "$WORK_C" "shared/qa1694")
RC_C=$?
[ "$RC_C" = "0" ] && pass "C: align rc=0" || fail "C: align rc=$RC_C"
[ -f "$WORK_C/$SUB_PATH/plugin.cfg" ] && pass "C: old-baseline gitlink still materialized" \
                                     || fail "C: child content missing after align"

echo "=== D) yield helper contract (direct) ==="
WORK_D=$(build_fixture "$TMPDIR/d") || exit 1
cd "$WORK_D" || exit 1
git checkout -qb shared/qa1694
commit_slice_form "$WORK_D"
SLICE_LOCAL=$(git rev-parse HEAD)
git reset -q --hard HEAD~1
gq submodule update --init --recursive >/dev/null 2>&1
( source "$HELPER_LIB"; yield_materialized_gitlinks_for_reset "$WORK_D" "$SLICE_LOCAL" )
RC_D=$?
[ "$RC_D" = "0" ] && pass "D: helper rc=0 on slice target" || fail "D: helper rc=$RC_D"
[ -z "$(find "$WORK_D/$SUB_PATH" -name .git 2>/dev/null)" ] && pass "D: deinit performed for slice target" \
                                                           || fail "D: no deinit performed"

WORK_D2=$(build_fixture "$TMPDIR/d2") || exit 1
( source "$HELPER_LIB"; yield_materialized_gitlinks_for_reset "$WORK_D2" "HEAD" )
RC_D2=$?
[ "$RC_D2" = "0" ] && pass "D2: helper rc=0 on gitlink target" || fail "D2: helper rc=$RC_D2"
[ -e "$WORK_D2/$SUB_PATH/.git" ] && pass "D2: gitlink target left untouched" \
                               || fail "D2: wrongly deinit'ed a still-gitlink target"

WORK_D3=$(build_fixture "$TMPDIR/d3") || exit 1
# Unmaterialized gitlink + slice-form target: the helper must be a no-op
# (`git submodule deinit` on an unmaterialized path is a safe no-op, but the
# materialized check keeps the helper from touching anything at all).
git -C "$WORK_D3" checkout -q -b slice-target
commit_slice_form "$WORK_D3"
SLICE_LOCAL2=$(git -C "$WORK_D3" rev-parse HEAD)
git -C "$WORK_D3" checkout -q -B master HEAD~1
gq -C "$WORK_D3" submodule deinit -f "$SUB_PATH" >/dev/null 2>&1
rm -rf "$WORK_D3/$SUB_PATH" "$WORK_D3/.git/modules/$SUB_PATH"
( source "$HELPER_LIB"; yield_materialized_gitlinks_for_reset "$WORK_D3" "$SLICE_LOCAL2" 2>/dev/null )
RC_D3=$?
[ "$RC_D3" = "0" ] && pass "D3: unmaterialized gitlink is a no-op (rc=0)" \
                   || fail "D3: unexpected rc=$RC_D3"

echo "=== D4) failing deinit fails the yield (git shim) ==="
WORK_D4=$(build_fixture "$TMPDIR/d4") || exit 1
cd "$WORK_D4" || exit 1
git checkout -q -b slice-target
commit_slice_form "$WORK_D4"
SLICE_LOCAL3=$(git rev-parse HEAD)
git checkout -q -B master HEAD~1
gq submodule update --init --recursive >/dev/null 2>&1
REAL_GIT=$(command -v git)
SHIM_DIR="$TMPDIR/shim"
mkdir -p "$SHIM_DIR"
cat > "$SHIM_DIR/git" <<SHIM
#!/bin/bash
for a in "\$@"; do
  if [ "\$a" = "deinit" ]; then
    echo "shim: deinit refused" >&2
    exit 128
  fi
done
exec "$REAL_GIT" "\$@"
SHIM
chmod +x "$SHIM_DIR/git"
( source "$HELPER_LIB"; PATH="$SHIM_DIR:$PATH"; yield_materialized_gitlinks_for_reset "$WORK_D4" "$SLICE_LOCAL3" 2>/dev/null )
RC_D4=$?
[ "$RC_D4" != "0" ] && pass "D4: deinit failure fails the yield (rc=$RC_D4)" \
                    || fail "D4: deinit failure swallowed (rc=0)"

echo "=== D5) unresolvable target is a no-op in the yield helper ==="
WORK_D5=$(build_fixture "$TMPDIR/d5") || exit 1
( source "$HELPER_LIB"; yield_materialized_gitlinks_for_reset "$WORK_D5" "origin/no-such-branch" 2>/dev/null )
RC_D5=$?
[ "$RC_D5" = "0" ] && pass "D5: helper rc=0 on unresolvable target" || fail "D5: rc=$RC_D5"
[ -e "$WORK_D5/$SUB_PATH/.git" ] && pass "D5: materialization untouched" \
                               || fail "D5: wrongly deinit'ed on unresolvable target"

echo "=== F) unregistered residue (empty _head_mode) is cleaned by the hook ==="
WORK_F=$(build_fixture "$TMPDIR/f") || exit 1
cd "$WORK_F" || exit 1
git checkout -qb shared/qa1694
gq push -q origin shared/qa1694
# Residue of an already-removed submodule: untracked dir + .git pointer.
mkdir -p "$WORK_F/stray"
printf 'gitdir: %s\n' "$WORK_F/.git/modules/stray" > "$WORK_F/stray/.git"
echo "stray" > "$WORK_F/stray/leftover.txt"
OUT_F=$(run_align "$HELPER_LIB" "$WORK_F" "shared/qa1694")
RC_F=$?
[ "$RC_F" = "0" ] && pass "F: align rc=0" || fail "F: align rc=$RC_F"
[ ! -e "$WORK_F/stray" ] && pass "F: unregistered residue removed" \
                        || fail "F: residue still present"

echo "=== G) registered materialized gitlink is never cleaned by the hook ==="
WORK_G=$(build_fixture "$TMPDIR/g") || exit 1
cd "$WORK_G" || exit 1
git checkout -qb shared/qa1694
gq push -q origin shared/qa1694
gq submodule update --init --recursive >/dev/null 2>&1
echo "scratch" > "$WORK_G/$SUB_PATH/local-scratch.txt"
OUT_G=$(run_align "$HELPER_LIB" "$WORK_G" "shared/qa1694")
RC_G=$?
[ "$RC_G" = "0" ] && pass "G: align rc=0" || fail "G: align rc=$RC_G"
[ -e "$WORK_G/$SUB_PATH/.git" ] && pass "G: registered gitlink keeps its pointer" \
                               || fail "G: registered gitlink was deinit'ed/cleaned"
[ -f "$WORK_G/$SUB_PATH/local-scratch.txt" ] && pass "G: untracked file inside registered submodule survives" \
                                            || fail "G: untracked file inside registered submodule was removed"

echo "=== E) align call site: failing deinit keeps HEAD and hints (M09) ==="
WORK_E=$(build_fixture "$TMPDIR/e") || exit 1
cd "$WORK_E" || exit 1
git checkout -qb shared/qa1694
commit_slice_form "$WORK_E"
gq push -q origin HEAD:shared/qa1694
git reset -q --hard HEAD~1
git checkout -q -B shared/qa1694 HEAD
gq submodule update --init --recursive >/dev/null 2>&1
GITLINK_SHA=$(git rev-parse HEAD)
[ -e "$WORK_E/$SUB_PATH/.git" ] && pass "E: precondition materialized" \
                              || fail "E: precondition not materialized"
REAL_GIT_E=$(command -v git)
SHIM_E="$TMPDIR/shim-e"
mkdir -p "$SHIM_E"
cat > "$SHIM_E/git" <<SHIM
#!/bin/bash
for a in "\$@"; do
  if [ "\$a" = "deinit" ]; then
    echo "shim: deinit refused" >&2
    exit 128
  fi
done
exec "$REAL_GIT_E" "\$@"
SHIM
chmod +x "$SHIM_E/git"
OUT_E=$(
    export GIT_CONFIG_COUNT=1
    export GIT_CONFIG_KEY_0=protocol.file.allow
    export GIT_CONFIG_VALUE_0=always
    export PATH="$SHIM_E:$PATH"
    source "$HELPER_LIB"
    cd "$WORK_E" || exit 1
    align_agent_branch_to_working_branch "$WORK_E" "shared/qa1694" "SUCCESS" "REBASE_FAIL"
) 2>&1
RC_E=$?
[ "$RC_E" = "0" ] && pass "E: align rc=0 (recoverable stop)" || fail "E: align rc=$RC_E"
[ "$(git -C "$WORK_E" rev-parse HEAD)" = "$GITLINK_SHA" ] && pass "E: HEAD did not move" \
                                                          || fail "E: HEAD moved despite a failed yield"
HINT_E=$(echo "$OUT_E" | jq -r '.hookSpecificOutput.additionalContext // empty' 2>/dev/null)
case "$HINT_E" in
    *让位失败*) pass "E: yield-failure hint emitted" ;;
    *) fail "E: expected 让位失败 hint — got: $HINT_E" ;;
esac

echo ""
echo "Results: PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
