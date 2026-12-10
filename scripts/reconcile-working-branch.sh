#!/bin/bash
set -euo pipefail

# Leader-only: 收尾把 origin 默认分支 merge 进共享工作分支（merge-commit 收尾
# 模型，SEE-1725 —— 开发中不跟 master，收尾统一整合一次）。
#
# Usage:
#   scripts/reconcile-working-branch.sh [--issue-id <id>] <working_branch>
#   scripts/reconcile-working-branch.sh --continue <working_branch>
#
# Normal flow: fetch → branch reconcile/<wb> off origin/<wb> → git merge
#   origin/<default branch>（resolved per-repo — SEE-1525; never hardcoded）
#   → (on conflict: human resolves on reconcile/<wb>, completes the merge,
#   then run --continue) → 普通推送（无 force；远端若被抢先会被 non-FF 拒绝，
#   重跑本脚本即可在最新 origin/<wb> 上重新 merge）。
# --continue: resume after a merge conflict — conclude the merge on the
#   existing reconcile/<wb> branch（merge 尚未提交则 git commit --no-edit 收尾）
#   and 普通推送。远端在冲突解决期间被推进时：脚本保留 reconcile/<wb>（含人工
#   解冲突提交），原地 merge 最新 origin/<wb> 后重推；追赶 merge 再冲突则交
#   人工解决后再次 --continue，推送仍被拒则重跑 --continue 追赶——人工解冲突
#   结果全程不丢（H1，SEE-1725 review）。
#
# Exit codes (runtime; pre-flight arg errors stay exit 1 per SEE-954):
#   0  success — <wb> now contains the origin default branch（含追赶合并）
#   1  merge conflict — reconcile/<wb> retained; resolve there then --continue
#      （normal 模式：与默认分支冲突；--continue 追赶：与最新 origin/<wb> 冲突）
#   2  push rejected (non-FF) — normal 模式：分支已清理，重跑本脚本在最新
#      origin/<wb> 上重新 merge；--continue 模式：分支已保留（含人工解冲突
#      提交），重跑 --continue 追赶
#   3  other error — not a repo, fetch/parse/checkout failure, unresolvable
#      origin default branch (SEE-1525: hard error — never merge a guessed base)

CONTINUE_MODE=0
ISSUE_ID_ARG=""
WORKING_BRANCH=""

print_usage() {
    echo "Usage: $0 [--issue-id <id>] <working_branch>"
    echo "       $0 --continue <working_branch>"
}

while [ $# -gt 0 ]; do
    case "$1" in
        --continue)
            CONTINUE_MODE=1; shift ;;
        --issue-id)
            [ $# -ge 2 ] || { print_usage >&2; exit 1; }
            ISSUE_ID_ARG="$2"; shift 2 ;;
        --issue-id=*)
            ISSUE_ID_ARG="${1#--issue-id=}"; shift ;;
        --help|-h)
            print_usage; exit 0 ;;
        *)
            if [ -z "$WORKING_BRANCH" ]; then
                WORKING_BRANCH="$1"
            else
                print_usage >&2; exit 1
            fi
            shift ;;
    esac
done

if [ -z "$WORKING_BRANCH" ]; then
    print_usage >&2
    exit 1
fi

# Locate the repo: honor PROJECT_ROOT, but detect via git itself so worktrees
# (where .git is a file pointing at the main repo) are handled correctly.
if [ -n "${PROJECT_ROOT:-}" ]; then
    if git -C "$PROJECT_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
        cd "$PROJECT_ROOT"
    fi
fi

if ! git rev-parse --git-dir >/dev/null 2>&1; then
    echo "[reconcile] 当前目录不是 git 仓库" >&2
    exit 3
fi

# Resolve origin's default branch per-repo (SEE-1525): the merge base must
# never be hardcoded (dev-forge defaults to main; master-default repos keep
# identical behavior). Same resolution chain as repo-checkout.sh's
# resolve_origin_default_branch, inlined because hook/reconcile scripts are
# deployed independently — no shared lib ships with them. Echoes empty when
# unresolvable (origin/HEAD absent AND ls-remote unreachable/unborn).
resolve_origin_default_branch() {
    local default_branch=""
    default_branch=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || true)
    default_branch=${default_branch#origin/}
    if [ -z "$default_branch" ] || ! git rev-parse --verify --quiet "origin/${default_branch}" >/dev/null 2>&1; then
        # 30s matches repo-checkout.sh's GIT_FETCH_TIMEOUT for origin lookups.
        # `|| true`: this script runs under `set -euo pipefail` — an unreachable
        # remote must degrade to "empty" (callers report loudly), not kill the
        # subshell before the readable error can be printed.
        default_branch=$(timeout 30 git ls-remote --symref origin HEAD 2>/dev/null \
            | awk '$1 == "ref:" { sub("^refs/heads/", "", $2); print $2; exit }') || true
    fi
    if [ -n "$default_branch" ] && ! git rev-parse --verify --quiet "origin/${default_branch}" >/dev/null 2>&1; then
        default_branch=""
    fi
    echo "$default_branch"
}

RECONCILE_BRANCH="reconcile/${WORKING_BRANCH//\//-}"

# Clear the blocked metadata that the retired §B auto-rebase pinned on conflict
# (SEE-1725: the writer is gone, but stale pins on in-flight issues are still
# cleaned here for compatibility). Resolve ISSUE_ID three ways so a manual
# Leader run (no task env) also clears it:
#   1. explicit --issue-id arg; 2. MULTICA_ISSUE_ID env; 3. derive from MULTICA_TASK_ID.
clear_blocked_metadata() {
    local resolved="${ISSUE_ID_ARG:-${MULTICA_ISSUE_ID:-}}"
    if [ -z "$resolved" ] && [ -n "${MULTICA_TASK_ID:-}" ]; then
        resolved=$(multica issue run-messages "$MULTICA_TASK_ID" --output json 2>/dev/null | node -e "
            let d=''; process.stdin.on('data', c => d += c);
            process.stdin.on('end', () => {
                try {
                    const msgs = JSON.parse(d);
                    if (msgs.length > 0 && msgs[0].issue_id) {
                        process.stdout.write(msgs[0].issue_id);
                    }
                } catch(e) {}
            });
        " 2>/dev/null || true)
    fi
    if [ -n "$resolved" ]; then
        multica issue metadata delete "$resolved" --key blocked_reason >/dev/null 2>&1 || true
        multica issue metadata delete "$resolved" --key waiting_on >/dev/null 2>&1 || true
    fi
}

# Drop the local reconcile branch (after a successful push so the next run
# starts clean). Best-effort: never masks the real exit code.
#
# Call-site safety: this cleanup only runs AFTER a successful push, and from
# the NORMAL mode's push-failure path (exit 2) — where the branch holds only
# the freshly-merged result and no manual work has happened on it yet. The
# --continue mode NEVER cleans up on push failure (H1, SEE-1725 review): its
# branch carries the human-resolved merge commit, so a rejected push keeps the
# branch and recovers in-script (merge latest origin/<wb>, retry) instead.
cleanup_reconcile_artifacts() {
    git checkout - >/dev/null 2>&1 || true
    git branch -D "$RECONCILE_BRANCH" >/dev/null 2>&1 || true
}

# True when a merge is still in progress on the current branch (MERGE_HEAD
# present in this worktree's git dir — for linked worktrees that resolves to
# .git/worktrees/<name>/, so each worktree owns its own state).
merge_in_progress() {
    local git_dir
    git_dir="$(git rev-parse --git-dir)"
    [ -f "${git_dir}/MERGE_HEAD" ]
}

# ------------------------------------------------------------------------
# --continue: conclude an in-progress merge on reconcile/<wb> and push.
# ------------------------------------------------------------------------
if [ "$CONTINUE_MODE" -eq 1 ]; then
    if ! git rev-parse --verify "$RECONCILE_BRANCH" >/dev/null 2>&1; then
        echo "[reconcile] --continue 需要 ${RECONCILE_BRANCH} 已存在，但未找到。请先正常运行本脚本。" >&2
        exit 3
    fi

    CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
    if [ "$CURRENT_BRANCH" != "$RECONCILE_BRANCH" ]; then
        git checkout "$RECONCILE_BRANCH" || {
            echo "[reconcile] --continue: 无法切到 ${RECONCILE_BRANCH}（可能有未提交改动）。请手动 checkout 后重试。" >&2
            exit 3
        }
    fi

    if merge_in_progress; then
        if [ -n "$(git diff --name-only --diff-filter=U 2>/dev/null)" ]; then
            echo "[reconcile] 仍有未解决的冲突文件。请在 ${RECONCILE_BRANCH} 上解决（git add）后再次运行：" >&2
            echo "  bash $0 --continue ${WORKING_BRANCH}" >&2
            exit 1
        fi
        echo "[reconcile] --continue: 收尾进行中的 merge..." >&2
        git commit --no-edit || {
            echo "[reconcile] merge commit 提交失败。请在 ${RECONCILE_BRANCH} 上检查状态后重试：" >&2
            echo "  bash $0 --continue ${WORKING_BRANCH}" >&2
            exit 1
        }
    fi

    echo "[reconcile] --continue: fetching origin..." >&2
    git fetch origin >/dev/null 2>&1 || { echo "[reconcile] fetch 失败" >&2; exit 3; }
    # Message-only resolution here: --continue never needs a merge base (the
    # merge is already done), so an unresolvable default branch must not
    # block the push — fall back to generic wording instead.
    DEFAULT_BRANCH=$(resolve_origin_default_branch)
    if ! git ls-remote --exit-code --heads origin "$WORKING_BRANCH" >/dev/null 2>&1; then
        echo "[reconcile] 远程不存在 origin/${WORKING_BRANCH}" >&2
        exit 3
    fi

    echo "[reconcile] --continue: 普通推送..." >&2
    if ! git push origin "${RECONCILE_BRANCH}:refs/heads/${WORKING_BRANCH}"; then
        # H1（SEE-1725 review）：走到这里的 reconcile/<wb> 已含人工解冲突的
        # merge 提交，绝不可 branch -D。按 merge-commit 模型原地追赶：merge
        # 最新 origin/<wb> 后重试普通推送；再被拒则保留分支交 Leader 重跑
        # --continue，人工解冲突结果全程不丢。
        echo "[reconcile] push 被拒（non-FF：另一 agent 在冲突解决期间向 ${WORKING_BRANCH} 推送了提交）。" >&2
        echo "[reconcile] --continue: 保留 ${RECONCILE_BRANCH}，merge 最新 origin/${WORKING_BRANCH} 后重试..." >&2
        git fetch origin >/dev/null 2>&1 || { echo "[reconcile] fetch 失败（${RECONCILE_BRANCH} 与人工解冲突提交已保留）" >&2; exit 3; }
        if ! git merge --no-edit "origin/${WORKING_BRANCH}"; then
            echo "[reconcile] 与最新 origin/${WORKING_BRANCH} 的 merge 发生冲突。人工解冲突提交仍保留在 ${RECONCILE_BRANCH}，请在该分支解决、完成 merge 后再次运行：" >&2
            echo "  bash $0 --continue ${WORKING_BRANCH}" >&2
            exit 1
        fi
        if git push origin "${RECONCILE_BRANCH}:refs/heads/${WORKING_BRANCH}"; then
            cleanup_reconcile_artifacts
            clear_blocked_metadata
            echo "[reconcile] 完成 — ${WORKING_BRANCH} 现在已包含 origin/${DEFAULT_BRANCH:-默认分支} 与抢先提交。" >&2
            exit 0
        fi
        echo "[reconcile] push 再次被拒（远端仍在推进）。人工解冲突提交已保留在 ${RECONCILE_BRANCH}，请重新运行：" >&2
        echo "  bash $0 --continue ${WORKING_BRANCH}" >&2
        exit 2
    fi

    echo "[reconcile] 切回之前分支并清理 ${RECONCILE_BRANCH}..." >&2
    git checkout - >/dev/null 2>&1 || true
    git branch -D "$RECONCILE_BRANCH" >/dev/null 2>&1 || true

    clear_blocked_metadata
    echo "[reconcile] 完成 — ${WORKING_BRANCH} 现在已包含 origin/${DEFAULT_BRANCH:-默认分支}。" >&2
    exit 0
fi

# ------------------------------------------------------------------------
# Normal mode: fresh reconcile from origin/<wb>.
# ------------------------------------------------------------------------

echo "[reconcile] fetching origin..." >&2
git fetch origin >/dev/null 2>&1 || { echo "[reconcile] fetch 失败" >&2; exit 3; }

if ! git ls-remote --exit-code --heads origin "$WORKING_BRANCH" >/dev/null 2>&1; then
    echo "[reconcile] 远程不存在 origin/${WORKING_BRANCH}" >&2
    exit 3
fi

# Merge base resolved per-repo (SEE-1525). Normal mode merges for real, so an
# unresolvable base is a HARD error before any state changes: this is a
# Leader-facing manual tool — a loud stop beats merging against a guessed ref.
DEFAULT_BRANCH=$(resolve_origin_default_branch)
if [ -z "$DEFAULT_BRANCH" ]; then
    echo "[reconcile] 无法解析 origin 默认分支（origin/HEAD 缺失且 ls-remote 不可达或结果未在本地）——不对猜测基准 merge，已中止。" >&2
    echo "[reconcile] 请检查 origin 配置/网络后重试。" >&2
    exit 3
fi

# Reentry safety: a reconcile/<wb> from a previous run may already exist. Never
# blindly `branch -D` it — it may hold human-resolved conflicts.
if git rev-parse --verify "$RECONCILE_BRANCH" >/dev/null 2>&1; then
    if ( git checkout -q "$RECONCILE_BRANCH" 2>/dev/null && merge_in_progress ); then
        echo "[reconcile] 检测到 ${RECONCILE_BRANCH} 仍处于 merge 进行中——未删除，以保留已解决的冲突。" >&2
        echo "[reconcile] 请在该分支上解决冲突后运行：" >&2
        echo "  bash $0 --continue ${WORKING_BRANCH}" >&2
        exit 1
    fi
    echo "[reconcile] ${RECONCILE_BRANCH} 已存在但未处于 merge。" >&2
    echo "[reconcile] 若其中含未推送的人工解决，请改用 --continue；若为旧残留，删除后重试：" >&2
    echo "  git branch -D ${RECONCILE_BRANCH} && bash $0 ${WORKING_BRANCH}" >&2
    exit 1
fi

echo "[reconcile] 从 origin/${WORKING_BRANCH} 创建分支 ${RECONCILE_BRANCH}..." >&2
git checkout -b "$RECONCILE_BRANCH" "origin/${WORKING_BRANCH}" || {
    echo "[reconcile] checkout 失败（可能本地有未提交改动）" >&2
    exit 3
}

echo "[reconcile] merge origin/${DEFAULT_BRANCH}..." >&2
if ! git merge --no-edit "origin/${DEFAULT_BRANCH}"; then
    echo "[reconcile] 发生冲突。请在 ${RECONCILE_BRANCH} 上解决冲突，完成 merge（git add + git merge --continue），然后运行：" >&2
    echo "  bash $0 --continue ${WORKING_BRANCH}" >&2
    echo "[reconcile]（不要重跑不带 --continue 的脚本，否则会丢弃已解决的冲突）" >&2
    exit 1
fi

echo "[reconcile] merge 干净，普通推送..." >&2
if ! git push origin "${RECONCILE_BRANCH}:refs/heads/${WORKING_BRANCH}"; then
    echo "[reconcile] push 被拒（non-FF：另一 agent 抢先向 ${WORKING_BRANCH} 推送）。请重新执行本脚本，以最新 origin/${WORKING_BRANCH} 重新 merge。" >&2
    cleanup_reconcile_artifacts
    exit 2
fi

echo "[reconcile] 切回之前分支并清理 ${RECONCILE_BRANCH}..." >&2
git checkout - >/dev/null 2>&1 || true
git branch -D "$RECONCILE_BRANCH" >/dev/null 2>&1 || true

clear_blocked_metadata
echo "[reconcile] 完成 — ${WORKING_BRANCH} 现在已包含 origin/${DEFAULT_BRANCH}。" >&2
