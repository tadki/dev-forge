#!/usr/bin/env python3
"""SEE-1694 §SPEC-111: repo-sync yields a materialized gitlink before the
fast-forward when the incoming commit no longer records a gitlink there.

A populated submodule worktree blocks git from replacing the gitlink with
regular tree entries, so the switch commit must first `git submodule deinit
-f` the directory. Still-gitlink and unmaterialized states are no-ops, and a
failed yield fails the sync without pulling.
"""

import logging
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "repo-sync"))

from repo_sync import (
    do_pull_ff_only,
    release_materialized_gitlink_for_fast_forward,
    run_sync,
)

SUB_PATH = "addons/godot_mcp"
CHILD_FILES = {
    "plugin.cfg": '[plugin]\nname="godot_mcp"\n',
    "plugin.gd": "@tool\nextends EditorPlugin\n",
}


def _git(cwd, args, check=True, allow_file=True):
    cmd = ["git"]
    if allow_file:
        # git >= 2.38.1 blocks file:// submodule clones (CVE-2022-39253).
        cmd += ["-c", "protocol.file.allow=always"]
    return subprocess.run(
        cmd + args, cwd=cwd, capture_output=True, text=True, check=check
    )


def _head(cwd) -> str:
    return _git(cwd, ["rev-parse", "HEAD"]).stdout.strip()


def _seed_child(tmp: str) -> str:
    sub_remote = os.path.join(tmp, "child.git")
    os.makedirs(sub_remote)
    _git(sub_remote, ["init", "--bare", "-b", "master"])
    seed = os.path.join(tmp, "child-seed")
    os.makedirs(seed)
    _git(seed, ["init", "-b", "master"])
    _git(seed, ["config", "user.email", "test@test.com"])
    _git(seed, ["config", "user.name", "Test"])
    for name, text in CHILD_FILES.items():
        Path(seed, name).write_text(text)
    _git(seed, ["add", "."])
    _git(seed, ["commit", "-m", "child v1"])
    _git(seed, ["remote", "add", "origin", sub_remote])
    _git(seed, ["push", "origin", "master"])
    return sub_remote


def _commit_slice_form(parent: str) -> None:
    """Replace the gitlink with regular files (the KOL switch commit).

    The file bytes are the child's own tree, mirroring the real switch where
    the vendored slice is byte-identical to the pinned submodule content.
    """
    _git(parent, ["rm", "-r", "--cached", SUB_PATH])
    _git(parent, ["rm", ".gitmodules"])
    dir_path = Path(parent, SUB_PATH)
    if dir_path.exists():
        import shutil

        shutil.rmtree(dir_path)
    dir_path.mkdir(parents=True)
    for name, text in CHILD_FILES.items():
        Path(dir_path, name).write_text(text)
    _git(parent, ["add", SUB_PATH])
    _git(parent, ["commit", "-m", "switch: vendor slice replaces gitlink"])


def _build_switch_trees(tmp: str) -> dict:
    """remote: master @ gitlink form, then a switch commit on a second branch
    pushed later so the work clone can sit on the pre-switch tip."""
    remote = os.path.join(tmp, "remote.git")
    sub_remote = _seed_child(tmp)
    os.makedirs(remote)
    _git(remote, ["init", "--bare", "-b", "master"])

    seed = os.path.join(tmp, "parent-seed")
    os.makedirs(seed)
    _git(seed, ["init", "-b", "master"])
    _git(seed, ["config", "user.email", "test@test.com"])
    _git(seed, ["config", "user.name", "Test"])
    Path(seed, "README.md").write_text("parent\n")
    _git(seed, ["add", "README.md"])
    _git(seed, ["commit", "-m", "base"])
    _git(seed, ["submodule", "add", sub_remote, SUB_PATH])
    _git(seed, ["commit", "-m", "add submodule"])
    _git(seed, ["remote", "add", "origin", remote])
    _git(seed, ["push", "-u", "origin", "master"])
    return {"remote": remote, "seed": seed}


def _clone_materialized(tmp: str, remote: str, name: str = "work") -> str:
    work = os.path.join(tmp, name)
    _git(tmp, ["clone", remote, work])
    _git(work, ["config", "user.email", "test@test.com"])
    _git(work, ["config", "user.name", "Test"])
    _git(work, ["submodule", "update", "--init", "--recursive"])
    return work


def _sync_config(work: str, tmp: str) -> dict:
    return {
        "repo_path": work,
        "remote": "origin",
        "branch": "master",
        "log_dir": os.path.join(tmp, "logs"),
        "state_file": os.path.join(tmp, "state.json"),
        "lock_file": os.path.join(tmp, "sync.lock"),
        "stash_on_dirty": True,
    }


@pytest.fixture
def switch_case():
    with tempfile.TemporaryDirectory() as d:
        trees = _build_switch_trees(d)
        work = _clone_materialized(d, trees["remote"])
        # Push the switch commit AFTER the work clone materialized the gitlink
        # form, so the workspace is one commit behind the target.
        _git(trees["seed"], ["config", "user.email", "test@test.com"])
        _git(trees["seed"], ["config", "user.name", "Test"])
        _commit_slice_form(trees["seed"])
        _git(trees["seed"], ["push", "origin", "master"])
        _git(work, ["fetch", "origin"])
        yield {"tmp": d, "work": work, "seed": trees["seed"],
               "target": _git(work, ["rev-parse", "origin/master"]).stdout.strip()}


def test_materialized_gitlink_to_slice_fast_forwards_cleanly(switch_case):
    work = switch_case["work"]
    assert Path(work, SUB_PATH, ".git").exists()  # precondition: materialized

    result = run_sync(_sync_config(work, switch_case["tmp"]), logging.getLogger("test"))

    assert result["success"], result["message"]
    assert _head(work) == switch_case["target"]
    # The yielded directory carries only the tracked slice — no submodule
    # plumbing left behind.
    assert not list(Path(work, SUB_PATH).rglob(".git"))
    status = _git(work, ["status", "--porcelain", "--", SUB_PATH]).stdout
    assert status.strip() == ""
    # A successful sync must not claim a restore (nothing was emptied-and-left).
    assert "restore" not in result["message"].lower()
    assert "pull success" in result["message"]


def test_target_still_gitlink_is_noop_at_yield(switch_case):
    """Sync to a tip that still records the gitlink: the yield must not
    deinit anything (the normal pull + materialize path owns it)."""
    work = switch_case["work"]
    # HEAD itself is the gitlink form — a valid "target still records a
    # gitlink" commit.
    ok, msg = release_materialized_gitlink_for_fast_forward(
        work, "HEAD", timeout=None
    )
    assert ok is True
    assert Path(work, SUB_PATH, ".git").exists()  # untouched


def test_unmaterialized_gitlink_is_noop_at_yield(switch_case):
    work = switch_case["work"]
    _git(work, ["submodule", "deinit", "-f", SUB_PATH])
    ok, msg = release_materialized_gitlink_for_fast_forward(
        work, "origin/master", timeout=None
    )
    assert ok is True
    assert "not materialized" in msg.lower()


def test_failed_pull_after_yield_restores_submodule_content(switch_case, monkeypatch, caplog):
    """§SPEC-111 counter-example: the yield deinits the addon, then the pull
    fails (network). The sync still fails, but the pinned submodule content is
    restored — a failing sync must never leave the checkout with the addon
    missing."""
    import repo_sync

    work = switch_case["work"]
    # Local file-transport remotes need this for the restore clone (git >=
    # 2.38.1 blocks file:// submodule transports by default).
    _git(work, ["config", "protocol.file.allow", "always"])
    assert Path(work, SUB_PATH, ".git").exists()

    real_git_run = repo_sync.git_run

    def fake_git_run(repo_path, args, check=True, timeout=None):
        if list(args[:2]) == ["pull", "--ff-only"]:
            return subprocess.CompletedProcess(["git"], 128, "", "simulated network failure")
        return real_git_run(repo_path, args, check=check, timeout=timeout)

    monkeypatch.setattr(repo_sync, "git_run", fake_git_run)

    with caplog.at_level(logging.WARNING, logger="repo_sync"):
        ok, msg = do_pull_ff_only(work, "origin", "master", True)

    assert ok is False
    assert "restore" in msg.lower()
    assert Path(work, SUB_PATH, ".git").exists()
    assert Path(work, SUB_PATH, "plugin.cfg").is_file()
    assert Path(work, SUB_PATH, "plugin.gd").is_file()
    # The restore outcome must be logged truthfully (not always "succeeded").
    restore_logs = [r.getMessage() for r in caplog.records if "restore" in r.getMessage()]
    assert restore_logs, "the restore attempt must be logged"
    assert "restore succeeded:" in restore_logs[-1]


def test_failed_restore_is_logged_as_failed(switch_case, monkeypatch, caplog):
    """When the restore itself cannot succeed, the log must say so — the
    checkout is still reported as a failed sync."""
    import repo_sync

    work = switch_case["work"]
    _git(work, ["config", "protocol.file.allow", "always"])

    real_git_run = repo_sync.git_run

    def fake_git_run(repo_path, args, check=True, timeout=None):
        if list(args[:2]) == ["pull", "--ff-only"]:
            return subprocess.CompletedProcess(["git"], 128, "", "simulated network failure")
        return real_git_run(repo_path, args, check=check, timeout=timeout)

    monkeypatch.setattr(repo_sync, "git_run", fake_git_run)
    # The restore step itself fails (child origin unreachable).
    monkeypatch.setattr(
        repo_sync,
        "do_submodule_update",
        lambda repo_path, timeout=None, logger=None: (
            False,
            "submodule update --init --recursive failed: simulated restore failure",
        ),
    )

    with caplog.at_level(logging.WARNING, logger="repo_sync"):
        ok, msg = do_pull_ff_only(work, "origin", "master", True)

    assert ok is False
    assert "restore" in msg.lower()
    restore_logs = [r.getMessage() for r in caplog.records if "restore" in r.getMessage()]
    assert restore_logs, "the failed restore must be logged"
    assert "restore failed:" in restore_logs[-1]


def test_stash_failure_without_yield_does_not_restore(monkeypatch, caplog):
    """Symmetric guard (R06): a stash failure with NO yield (target still
    gitlink-form) must not claim or perform a restore — nothing was emptied."""
    import repo_sync

    with tempfile.TemporaryDirectory() as d:
        trees = _build_switch_trees(d)
        work = _clone_materialized(d, trees["remote"])
        _git(work, ["config", "protocol.file.allow", "always"])
        _git(work, ["fetch", "origin"])
        Path(work, "README.md").write_text("dirty\n")

        with caplog.at_level(logging.WARNING, logger="repo_sync"):
            ok, msg = do_pull_ff_only(work, "origin", "master", False)

        assert ok is False
        assert "stash_on_dirty disabled" in msg
        assert "restore" not in msg.lower()
        assert not [r for r in caplog.records if "restore" in r.getMessage()]
        assert Path(work, SUB_PATH, ".git").exists()
        assert Path(work, SUB_PATH, "plugin.cfg").is_file()


def test_unresolvable_target_fails_closed(switch_case):
    """A fast-forward target that cannot be resolved must fail the yield —
    never fall through to a pull it cannot judge."""
    work = switch_case["work"]
    ok, msg = release_materialized_gitlink_for_fast_forward(
        work, "origin/no-such-branch", timeout=None
    )
    assert ok is False
    assert "cannot resolve" in msg


def test_no_gitlinks_is_an_explicit_noop(tmp_path):
    """A repo without index gitlinks reports the no-op explicitly (not a
    silent empty string) — the caller's message must stay diagnosable."""
    plain = tmp_path / "plain"
    plain.mkdir()
    _git(str(plain), ["init", "-q", "-b", "master"])
    _git(str(plain), ["config", "user.email", "t@t"])
    _git(str(plain), ["config", "user.name", "T"])
    Path(plain, "a.txt").write_text("a")
    _git(str(plain), ["add", "."])
    _git(str(plain), ["commit", "-qm", "c1"])

    ok, msg = release_materialized_gitlink_for_fast_forward(
        str(plain), "HEAD", timeout=None
    )
    assert ok is True
    assert "no gitlinks" in msg


def test_stash_failure_after_yield_restores_submodule_content(switch_case, caplog):
    """§SPEC-111: a stash failure after the yield must also restore the
    pinned submodule content — the sync still fails, but the checkout keeps
    the addon."""
    work = switch_case["work"]
    _git(work, ["config", "protocol.file.allow", "always"])
    # Dirty parent tree + stash_on_dirty disabled => the stash step refuses.
    Path(work, "README.md").write_text("dirty\n")

    with caplog.at_level(logging.WARNING, logger="repo_sync"):
        ok, msg = do_pull_ff_only(work, "origin", "master", False)

    assert ok is False
    assert "stash_on_dirty disabled" in msg
    assert "restore" in msg.lower()
    assert Path(work, SUB_PATH, "plugin.cfg").is_file()
    assert Path(work, SUB_PATH, ".git").exists()
    restore_logs = [r.getMessage() for r in caplog.records if "restore" in r.getMessage()]
    assert restore_logs, "the stash-failure restore must be logged"
    assert "restore succeeded:" in restore_logs[-1]


def test_sync_fails_but_restores_after_yield(switch_case, monkeypatch):
    """Same counter-example at sync level: run_sync reports failure while the
    addon content is back in place."""
    import repo_sync

    work = switch_case["work"]
    _git(work, ["config", "protocol.file.allow", "always"])
    before = _head(work)

    real_git_run = repo_sync.git_run

    def fake_git_run(repo_path, args, check=True, timeout=None):
        if list(args[:2]) == ["pull", "--ff-only"]:
            return subprocess.CompletedProcess(["git"], 128, "", "simulated network failure")
        return real_git_run(repo_path, args, check=check, timeout=timeout)

    monkeypatch.setattr(repo_sync, "git_run", fake_git_run)

    result = run_sync(_sync_config(work, switch_case["tmp"]), logging.getLogger("test"))

    assert result["success"] is False
    assert "restore" in result["message"].lower()
    assert _head(work) == before  # HEAD did not move
    assert Path(work, SUB_PATH, "plugin.cfg").is_file()
    assert Path(work, SUB_PATH, ".git").exists()


def test_no_restore_claimed_when_nothing_was_yielded(monkeypatch):
    """A failed pull without a yield (target still gitlink-form) must not claim
    a restore — nothing was emptied."""
    import repo_sync

    with tempfile.TemporaryDirectory() as d:
        trees = _build_switch_trees(d)
        work = _clone_materialized(d, trees["remote"])
        _git(work, ["config", "protocol.file.allow", "always"])
        _git(work, ["fetch", "origin"])

        real_git_run = repo_sync.git_run

        def fake_git_run(repo_path, args, check=True, timeout=None):
            if list(args[:2]) == ["pull", "--ff-only"]:
                return subprocess.CompletedProcess(["git"], 128, "", "simulated network failure")
            return real_git_run(repo_path, args, check=check, timeout=timeout)

        monkeypatch.setattr(repo_sync, "git_run", fake_git_run)

        ok, msg = do_pull_ff_only(work, "origin", "master", True)

    assert ok is False
    assert "restore" not in msg.lower()


def test_yield_failure_blocks_the_pull(switch_case, monkeypatch):
    """A failing `git submodule deinit -f` must fail the sync with the reason
    and leave HEAD where it was (pull never runs)."""
    import repo_sync

    real_git_run = repo_sync.git_run

    def fake_git_run(repo_path, args, check=True, timeout=None):
        if list(args[:2]) == ["submodule", "deinit"]:
            return subprocess.CompletedProcess(
                ["git"], 128, "", "simulated deinit failure"
            )
        return real_git_run(repo_path, args, check=check, timeout=timeout)

    monkeypatch.setattr(repo_sync, "git_run", fake_git_run)
    work = switch_case["work"]
    before = _head(work)

    result = run_sync(_sync_config(work, switch_case["tmp"]), logging.getLogger("test"))

    assert result["success"] is False
    assert "deinit" in result["message"].lower()
    assert _head(work) == before  # pull never ran
