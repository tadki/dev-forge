"""SEE-1677 §SPEC-009 — godot-mcp repo-sync 注册与钩子仓库表登记的行为判据.

覆盖四条机器判据的可回归形态：
- 注册文件可被既有 loader 读入（单仓形态 + repos.d 目录形态）
- toolchain-start.sh 注册扫描：拉起 godot-mcp、仍跳过 enabled=false 的 devforge
  （真脚本 + python3/MULTICA 双桩，零真实 daemon、零真实 multica 调用）
- 钩子仓库表使用方（push-guard 引擎）：force 拦截覆盖 godot-mcp 全部分支；
  master 门作用域不变（仍限 kol/gqt，边界显式钉住并在交付评论披露）
- 同步周期：预建 gitignored dist + 已写同步日志后 ff-only 成功，检出
  porcelain 为空（日志/状态落点在检出外的取舍由此判据钉住）
"""

import json
import logging
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
ASSETS_ROOT = Path(os.environ.get("DEVFORGE_ASSETS_ROOT", str(Path.home() / "tools" / "dev-forge-assets")))
sys_path_repo_sync = str(REPO_ROOT / "repo-sync")
if sys_path_repo_sync not in sys.path:
    sys.path.insert(0, sys_path_repo_sync)

from repo_sync import Direction, run_sync  # noqa: E402
from repo_sync_daemon import load_config as daemon_load_config  # noqa: E402

GODOT_MCP_REG = REPO_ROOT / "repo-sync" / "repos.d" / "godot-mcp.json"
REGISTRY_DIR = REPO_ROOT / "repo-sync" / "repos.d"
REPOS_JSON = ASSETS_ROOT / "hooks" / "repos.json"
GATES_JSON = ASSETS_ROOT / "hooks" / "rules.d" / "push-guard-gates.json"
TOOLCHAIN_START = REPO_ROOT / "launch" / "toolchain-start.sh"
ENGINE = REPO_ROOT / "packages" / "engine" / "unified" / "engine.js"

GODOT_MCP_GIT = "https://github.com/tadki/godot-mcp.git"
DEVFORGE_GIT = "https://github.com/tadki/dev-forge.git"


def _git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
    )


def _quiet_logger() -> logging.Logger:
    logger = logging.getLogger("see1677-registration-test")
    logger.addHandler(logging.NullHandler())
    logger.propagate = False
    return logger


# ---------------------------------------------------------------------------
# 判据 1a：注册文件被既有 loader 读入（单仓形态）
# ---------------------------------------------------------------------------


def test_registration_loads_via_single_file_loader():
    cfg = daemon_load_config(GODOT_MCP_REG)
    assert cfg["name"] == "godot-mcp"
    assert cfg["repo_path"] == "/home/jerry/tools/godot-mcp"
    assert cfg["branch"] == "release"
    assert cfg["remote"] == "origin"
    assert cfg["ff_only"] is True
    assert cfg["dry_run"] is False
    assert cfg["stash_on_dirty"] is True
    # §SPEC-027: tracking a non-default branch requires the explicit
    # declaration in the registration — godot-mcp declares it.
    assert cfg["track_non_default_branch"] is True
    # 告警落点与其余 repo-sync 登记同源（SEE-476 机制 issue，devforge/kol 同用）。
    assert cfg["alert_issue_id"] == "a3181de2-539c-4624-9db8-30b1003ec6f9"
    # 日志/状态落点必须在规范检出之外：godot-mcp 的 .gitignore 不忽略 .dev，
    # 仓内日志会把检出弄脏，判据 4 的「同步后 porcelain 为空」就不成立。
    repo_root = Path(cfg["repo_path"])
    assert repo_root not in Path(cfg["log_dir"]).parents
    assert repo_root not in Path(cfg["state_file"]).parents
    assert cfg["log_dir"] != cfg["state_file"]


def test_registration_appears_exactly_once_in_registry_dir_mode():
    cfg = daemon_load_config(REGISTRY_DIR)
    names = [entry["name"] for entry in cfg["_registries"]]
    assert names.count("godot-mcp") == 1


def test_branch_guard_rejects_release_without_declaration(tmp_path):
    # §SPEC-027 路径一：没有显式声明的登记仍然只接受 master/main——未声明而
    # 写 release 的登记被 persistent 拒绝（既有保护零削弱）。
    from repo_sync import ensure_on_registered_branch

    repo = tmp_path / "repo-nodecl"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "release")
    _git(repo, "config", "user.email", "test@test.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "a.txt").write_text("a")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "init")

    ok, msg, had_stash = ensure_on_registered_branch(
        str(repo), "release", True, False, _quiet_logger(), track_non_default_branch=False
    )
    assert ok is False, f"undeclared release branch accepted: {msg}"
    assert "only 'master' or 'main'" in msg
    assert had_stash is False


def test_branch_guard_accepts_release_with_declaration(tmp_path):
    # §SPEC-027 路径二：登记显式声明跟踪非默认分支才放开；放开后 guard 对该
    # 分支施用与默认分支完全相同的保护（此处：检出已在注册分支上 → no-op）。
    from repo_sync import ensure_on_registered_branch

    repo = tmp_path / "repo-declared"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "release")
    _git(repo, "config", "user.email", "test@test.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "a.txt").write_text("a")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "init")

    ok, msg, had_stash = ensure_on_registered_branch(
        str(repo), "release", True, False, _quiet_logger(), track_non_default_branch=True
    )
    assert ok, f"declared release branch rejected: {msg}"
    assert "already on release" in msg
    assert had_stash is False


def test_run_sync_rejects_undeclared_release_registration(tmp_path):
    # §SPEC-027 路径一的 run_sync 级钉：未声明而写 release 的登记在 branch
    # guard 处 persistent 失败，同步体不执行。
    config = {
        "repo_path": str(tmp_path / "repo"),
        "remote": "origin",
        "branch": "release",
        "log_dir": str(tmp_path / "logs"),
        "state_file": str(tmp_path / "state.json"),
        "lock_file": str(tmp_path / "sync.lock"),
        "stash_on_dirty": True,
    }
    (tmp_path / "repo").mkdir()

    result = run_sync(config, _quiet_logger(), direction=Direction.PULL_ONLY)
    assert result["success"] is False
    assert result["action"] == "branch_guard"
    assert "only 'master' or 'main'" in result["message"]
    assert result["error_category"] == "persistent"


# ---------------------------------------------------------------------------
# 判据 1b：钩子仓库表登记（jq 判据的回归形态：id 序列 + 登记说明含 force 覆盖）
# ---------------------------------------------------------------------------


def test_hooks_registry_lists_godot_mcp_last_with_force_coverage_note():
    data = json.loads(REPOS_JSON.read_text(encoding="utf-8"))
    ids = [repo["id"] for repo in data["repos"]]
    assert ids == ["devforge", "kol", "gqt", "godot-mcp"]
    entry = data["repos"][-1]
    assert entry["git"] == GODOT_MCP_GIT
    assert "force" in entry["notes"]
    assert "全部分支" in entry["notes"]


# ---------------------------------------------------------------------------
# 判据 2a：toolchain-start.sh 注册扫描（真脚本 + 双桩）
# ---------------------------------------------------------------------------


def _enabled_registrations() -> set[str]:
    enabled = set()
    for reg in REGISTRY_DIR.glob("*.json"):
        body = reg.read_text(encoding="utf-8")
        if not re.search(r'"enabled"\s*:\s*false', body):
            enabled.add(reg.name)
    return enabled


def test_toolchain_start_scan_enrolls_godot_mcp_and_skips_devforge(tmp_path):
    spawn_log = tmp_path / "spawn.log"
    bindir = tmp_path / "stub-bin"
    bindir.mkdir()
    python3_stub = bindir / "python3"
    python3_stub.write_text(
        "#!/usr/bin/env bash\n"
        f'printf \'%s\\n\' "$*" >> "{spawn_log}"\n'
        "exit 0\n"
    )
    python3_stub.chmod(0o755)
    multica_stub = bindir / "multica-stub"
    # daemon status 非零 → 脚本视为「不可判」走 exec 前台分支 → exec 桩即退出。
    multica_stub.write_text("#!/usr/bin/env bash\nexit 1\n")
    multica_stub.chmod(0o755)

    env = {
        **os.environ,
        "PATH": f"{bindir}:{os.environ['PATH']}",
        "MULTICA": "multica-stub",
        "TOOLCHAIN_DAEMON_LOG": str(tmp_path / "daemon.log"),
    }
    proc = subprocess.run(
        ["bash", str(TOOLCHAIN_START)],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    out = proc.stdout
    assert "Skipping repo-sync daemon for 'devforge'" in out
    assert "Starting repo-sync daemon for 'godot-mcp'" in out
    assert "Starting repo-sync daemon for 'devforge'" not in out

    # nohup 桩是子进程，脚本退出后仍在写日志——带上限的 predicate 轮询等齐。
    enabled_count = len(_enabled_registrations())
    records: list[str] = []
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        records = (
            spawn_log.read_text(encoding="utf-8").splitlines()
            if spawn_log.exists()
            else []
        )
        if len([r for r in records if r.endswith(".json")]) >= enabled_count:
            break
        time.sleep(0.2)
    configs = [r for r in records if r.endswith(".json")]
    assert len(configs) == enabled_count
    assert any(r.endswith("godot-mcp.json") for r in configs)
    assert not any(r.endswith("devforge.json") for r in configs)


# ---------------------------------------------------------------------------
# 判据 2b：钩子注册表使用方（push-guard 引擎）对新增条目的行为覆盖
# ---------------------------------------------------------------------------


def _engine_decision(workdir: Path, cmd: str) -> str:
    payload = json.dumps(
        {
            "tool_name": "Bash",
            "hook_event_name": "PreToolUse",
            "tool_input": {"command": cmd},
        }
    )
    state_dir = workdir.parent / "hook-state"
    state_dir.mkdir(exist_ok=True)
    env = {
        **os.environ,
        "UNIFIED_RULES_FILE": str(GATES_JSON),
        "HOOK_REPO_REGISTRY": str(REPOS_JSON),
        "HOOK_STATE_DIR": str(state_dir),
        "HOOK_FIRE_LOG": str(workdir.parent / "fire.log"),
        "HOOK_SCOPE_ID": "see1677-registration-suite",
    }
    proc = subprocess.run(
        # 经 bash 包装 exec node：与生产通路（unified-hook.sh）及本套件既有
        # .sh harness 同形；python 直连 node 的 stdin 递交在引擎侧评估行为
        # 不同（多轮对照实测稳定复现，见交付评论披露）。
        ["bash", "-c", 'printf \'%s\' "$HOOK_PAYLOAD" | exec node "$1"', "_", str(ENGINE)],
        cwd=workdir,
        capture_output=True,
        text=True,
        env={**env, "HOOK_PAYLOAD": payload},
        timeout=60,
    )
    return proc.stdout


def _fixture_worktree(parent: Path, name: str, origin_url: str) -> Path:
    work = parent / name
    work.mkdir()
    _git(work, "init", "-q", "-b", "main")
    _git(work, "config", "user.email", "test@test.com")
    _git(work, "config", "user.name", "Test")
    _git(work, "commit", "-q", "--allow-empty", "-m", "init")
    _git(work, "remote", "add", "origin", origin_url)
    return work


def test_force_gate_covers_godot_mcp_all_branches(tmp_path):
    for i, cmd in enumerate(
        (
            "git push --force origin release",
            "git push --force-with-lease origin main",
            "git push -f origin feature/x",
        )
    ):
        work = _fixture_worktree(tmp_path, f"force-case-{i}", GODOT_MCP_GIT)
        out = _engine_decision(work, cmd)
        assert "permissionDecision" in out, f"no decision for: {cmd}"
        assert "deny" in out, f"force push not denied: {cmd} -> {out}"
        assert "禁止 force-push" in out, f"force deny without canonical message: {cmd}"


def test_non_force_push_to_release_stays_allowed(tmp_path):
    work = _fixture_worktree(tmp_path, "allow-case", GODOT_MCP_GIT)
    out = _engine_decision(work, "git push origin release")
    assert out.strip() == "", f"non-force shared-branch push unexpectedly denied: {out}"


def test_master_gate_scope_unchanged_for_godot_mcp(tmp_path):
    # 边界钉：本批登记只扩 force 门；master 门作用域仍限 kol/gqt（Owner
    # 2026-11-03 定案），godot-mcp main 直推不在本地 master 门内——远端 main
    # 由 GitHub ruleset 保护（与 kol/gqt 同款口径）。若后续扩围，本断言随之改。
    work = _fixture_worktree(tmp_path, "master-boundary", GODOT_MCP_GIT)
    out = _engine_decision(work, "git push origin main")
    assert out.strip() == "", f"master gate unexpectedly covers godot-mcp: {out}"


def test_kol_gqt_gates_unchanged(tmp_path):
    # 邻域钉：登记 godot-mcp 不改变既有两库的门禁行为。
    kol = _fixture_worktree(tmp_path, "kol-regression", "https://github.com/tadki/KingOfLikes-Godot.git")
    out = _engine_decision(kol, "git push --force origin feature/x")
    assert "deny" in out and "禁止 force-push" in out


# ---------------------------------------------------------------------------
# 判据 3：同步周期 —— 预建 dist + 已写日志后 ff-only 成功、porcelain 为空
# ---------------------------------------------------------------------------


def test_sync_cycle_ff_only_with_prebuilt_dist_and_logs(tmp_path):
    cfg = daemon_load_config(GODOT_MCP_REG)

    # 沙箱规范检出：bare origin（release）+ 种子仓推首提交（含忽略 dist 的
    # .gitignore，镜像真实 godot-mcp 的 server/dist/ 忽略），再推进 origin。
    seed = tmp_path / "seed"
    seed.mkdir()
    _git(seed, "init", "-q", "-b", "release")
    _git(seed, "config", "user.email", "test@test.com")
    _git(seed, "config", "user.name", "Test")
    (seed / ".gitignore").write_text("server/dist/\n")
    (seed / "README.md").write_text("seed\n")
    _git(seed, "add", "-A")
    _git(seed, "commit", "-q", "-m", "seed")
    bare = tmp_path / "origin.git"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "release")
    _git(seed, "remote", "add", "origin", str(bare))
    _git(seed, "push", "-q", "-u", "origin", "release")

    local = tmp_path / "checkout"
    _git(tmp_path, "clone", "-q", "-b", "release", str(bare), str(local))

    # origin 前进一个提交 → 本轮同步应走 ff-only 拉到它。
    (seed / "README.md").write_text("advanced\n")
    _git(seed, "commit", "-aqm", "advance")
    _git(seed, "push", "-q", "origin", "release")

    # 预建 gitignored dist + 预先写好的同步日志（日志在检出外）。
    dist_dir = local / "server" / "dist"
    dist_dir.mkdir(parents=True)
    (dist_dir / "cli.js").write_text("// prebuilt\n")
    log_dir = tmp_path / "logs"
    log_dir.mkdir()
    (log_dir / "repo-sync-daemon.log").write_text("prior cycle\n")

    cfg["repo_path"] = str(local)
    cfg["log_dir"] = str(log_dir)
    cfg["state_file"] = str(tmp_path / "repo-sync-state.json")
    cfg["lock_file"] = str(tmp_path / "sync.lock")

    result = run_sync(cfg, _quiet_logger(), direction=Direction.PULL_ONLY)
    assert result["success"] is True, f"run_sync failed: {result}"

    local_head = _git(local, "rev-parse", "HEAD").stdout.strip()
    origin_head = _git(bare, "rev-parse", "release").stdout.strip()
    assert local_head == origin_head, "ff-only cycle did not catch up to origin"

    porcelain = _git(local, "status", "--porcelain").stdout
    assert porcelain == "", f"checkout dirty after sync: {porcelain!r}"
