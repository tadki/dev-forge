"""§SPEC-012 + §SPEC-029 (SEE-1677 PR-d2): 日检新增三项 + addon_incompatible 失败码。

H1 规范检出（canonical checkout）存在且 HEAD == release 头；缺失 = 红线；
    HEAD 不一致 = 告警；取不到证据 = 「未知」告警（不当作通过）。
H2 钩子解析结果指向规范检出：日检 source 钩子实际使用的
    godot-mcp-launch-path.lib.sh 并调用同一个 mcp_launch_script 解析函数
    （不复刻路径逻辑）。S4 改解析函数之前（D2 部署后、D3 之前）的阶段性
    结果是告警（legacy 子模块路径），S4 之后自动转 ok——本文件只钉判定逻辑，
    解析函数的演进由 lib 自身承载。
H3 在役 proxy / launcher 进程命令行与最近 launcher 日志出现
    `addons/godot_mcp/launch` → 告警；进程表与日志读不到证据的每一种情形
    都报「未知」；扫描只读且开销有上界（cmdline 截 4KB、日志 safe_read 截断）。
§SPEC-029 失败码分类识别 `addon_incompatible`（CLI 门禁拒绝日志行），不再
    只计入通用 error 码。
"""

import argparse
import os
import subprocess
import sys

import pytest

TOOLCHAIN_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "toolchain")
REPO_ROOT = os.path.dirname(TOOLCHAIN_DIR)
sys.path.insert(0, TOOLCHAIN_DIR)

import toolchain_daily_check as tdc  # noqa: E402

REAL_LIB = os.path.join(REPO_ROOT, "claude-hooks", "scripts",
                        "godot-mcp-launch-path.lib.sh")
CANONICAL = "/home/jerry/tools/godot-mcp"


@pytest.fixture(autouse=True)
def _restore_module_constants(monkeypatch):
    """Restore module constants after each test (prevent test-ordering leaks)."""
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT",
                        os.path.expanduser("~/tools/godot-mcp"))


@pytest.fixture(autouse=True)
def _safe_h3_baseline(monkeypatch):
    """Every dim_h() call runs all three checks — pin h3 to a clean state
    so h1/h2-only tests don't blow up on real /proc state."""
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
                        lambda: iter([(1, "bash /home/jerry/tools/godot-mcp/launch/godot-mcp-launcher.sh")]))
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])


@pytest.fixture()
def checker(tmp_path):
    return tdc.DailyCheck(argparse.Namespace(report_dir=str(tmp_path)))


@pytest.fixture()
def canonical_root(tmp_path):
    """造一个规范检出夹具：.git 目录占位 + 可控 HEAD 内容由测试写。"""
    root = tmp_path / "canonical-godot-mcp"
    (root / ".git").mkdir(parents=True)
    return str(root)


def _use_canonical(root):
    tdc.CANONICAL_GODOT_MCP_ROOT = str(root)


def _git_out(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True,
                          text=True, check=True).stdout.strip()


# ---------------------------------------------------------------------------
# H1: 规范检出存在性 / HEAD 一致性
# ---------------------------------------------------------------------------


def test_h1_missing_canonical_is_redline(checker, tmp_path):
    _use_canonical(str(tmp_path / "does-not-exist"))
    checker.dim_h()
    levels = {(f["code"], f["level"]) for f in checker.findings}
    assert ("h1_canonical_missing", tdc.FAIL) in levels
    assert checker.redlines, "缺失规范检出必须是红线"


def test_h1_head_match_is_ok(checker, canonical_root):
    _use_canonical(canonical_root)
    _git_out(canonical_root, "init", "-q", "-b", "release")
    _git_out(canonical_root, "commit", "--allow-empty", "-q", "-m", "init")
    _git_out(canonical_root, "update-ref", "refs/remotes/origin/release", "HEAD")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_canonical_ok") == tdc.OK
    assert not any(c.startswith("h1_") and c != "h1_canonical_ok"
                   for c in codes)


def test_h1_head_diverged_is_warn_not_redline(checker, canonical_root):
    _use_canonical(canonical_root)
    _git_out(canonical_root, "init", "-q", "-b", "release")
    _git_out(canonical_root, "commit", "--allow-empty", "-q", "-m", "one")
    first_sha = _git_out(canonical_root, "rev-parse", "HEAD")
    _git_out(canonical_root, "commit", "--allow-empty", "-q", "-m", "two")
    _git_out(canonical_root, "update-ref", "refs/remotes/origin/release",
             first_sha)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_head_diverged") == tdc.WARN
    assert "h1_canonical_missing" not in codes
    assert not checker.redlines, "HEAD 不一致是告警，不得升红线"


# ---------------------------------------------------------------------------
# H2: 钩子解析（source 同一个 launch-path lib 调用同一个 mcp_launch_script）
# ---------------------------------------------------------------------------


@pytest.fixture()
def hook_lib(tmp_path):
    """真库的受控替身：同一 mcp_launch_script 接口，输出路径由 env 注入。"""
    lib = tmp_path / "godot-mcp-launch-path.lib.sh"
    lib.write_text(
        "#!/usr/bin/env bash\n"
        "# SEE-1677 test double: same interface, controlled target.\n"
        "mcp_launch_script() {\n"
        '    local name="$1"\n'
        '    printf \'%s\\n\' "$SEE1677_FAKE_LAUNCH_PATH/$name"\n'
        "    return 0\n"
        "}\n", encoding="utf-8")
    tdc.HOOK_LAUNCH_PATH_LIB = str(lib)
    return str(lib)


def test_h2_legacy_submodule_path_is_warn(checker, hook_lib, tmp_path):
    # S4 之前的解析结果：KOL 子模块挂载路径 → 阶段性告警（D2 后、D3 前钉住）
    tdc.SEE1677_FAKE_LAUNCH_PATH = "/mnt/d/GodotProjects/king-of-likes/addons/godot_mcp/launch"
    os.environ["SEE1677_FAKE_LAUNCH_PATH"] = tdc.SEE1677_FAKE_LAUNCH_PATH
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_legacy_path") == tdc.WARN
    assert "h2_canonical" not in codes
    del os.environ["SEE1677_FAKE_LAUNCH_PATH"]


def test_h2_canonical_path_is_ok(checker, hook_lib):
    # S4 改解析函数之后：返回规范检出路径 → ok
    os.environ["SEE1677_FAKE_LAUNCH_PATH"] = CANONICAL + "/launch"
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_canonical") == tdc.OK
    assert "h2_legacy_path" not in codes
    del os.environ["SEE1677_FAKE_LAUNCH_PATH"]


def test_h2_resolution_failure_is_unknown_not_ok(checker, hook_lib, tmp_path):
    # 解析函数 rc!=0（解析不到）→ 「未知」告警，不得当作通过
    lib = tmp_path / "failing-lib.sh"
    lib.write_text(
        "#!/usr/bin/env bash\n"
        "mcp_launch_script() { return 1; }\n", encoding="utf-8")
    tdc.HOOK_LAUNCH_PATH_LIB = str(lib)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_unknown") == tdc.WARN
    assert "h2_canonical" not in codes
    assert "h2_legacy_path" not in codes


def test_h2_missing_lib_is_unknown(checker, tmp_path):
    tdc.HOOK_LAUNCH_PATH_LIB = str(tmp_path / "no-such-lib.sh")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_unknown") == tdc.WARN


# ---------------------------------------------------------------------------
# H3: 在役进程命令行 + launcher 日志的子模块路径残留
# ---------------------------------------------------------------------------


def test_h3_live_process_with_submodule_path_is_warn(checker, monkeypatch):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
                        lambda: iter([(4242, "node /mnt/d/x/addons/godot_mcp/launch/godot-mcp-proxy.mjs"),
                                 (4243, "bash /home/jerry/tools/godot-mcp/launch/godot-mcp-launcher.sh")]))
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_live_processes") == tdc.WARN
    msg = next(f["message"] for f in checker.findings
               if f["code"] == "h3_live_processes")
    assert "4242" in msg and "4243" not in msg, "只报含子模块路径的进程"


def test_h3_launcher_log_with_submodule_path_is_warn(checker, monkeypatch, tmp_path):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    log = tmp_path / "godot-mcp-launcher-Bachi.log"
    log.write_text("2026-12-02T00:00:00Z normal line\n"
                   "using /mnt/d/x/addons/godot_mcp/launch/env.sh\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("Bachi", str(tmp_path), str(log))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_launcher_logs") == tdc.WARN


def test_h3_clean_environment_is_ok(checker, monkeypatch):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
                        lambda: [(500, "bash /home/jerry/tools/godot-mcp/launch/godot-mcp-launcher.sh")])
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("Bachi", "/tmp", "/tmp/see1677-h3-empty.log")])
    open("/tmp/see1677-h3-empty.log", "w", encoding="utf-8").write(
        "2026-12-02T00:00:00Z clean\n")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_clean") == tdc.OK
    assert "h3_launcher_logs" not in codes
    assert "h3_live_processes" not in codes
    os.remove("/tmp/see1677-h3-empty.log")


def test_h3_no_evidence_is_unknown_not_ok(checker, monkeypatch, tmp_path):
    # 进程表不可用 + 日志源缺失 → 「未知」告警，不得当作通过
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: None)  # 进程表不可用哨兵
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN
    assert codes.get("h3_clean") != tdc.OK


def test_h3_missing_log_file_is_unknown(checker, monkeypatch, tmp_path):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
                        lambda: [(600, "bash /home/jerry/tools/godot-mcp/launch/godot-mcp-launcher.sh")])
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("Bachi", str(tmp_path), str(tmp_path / "gone.log"))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN


# ---------------------------------------------------------------------------
# §SPEC-029: 失败码分类认得 addon_incompatible
# ---------------------------------------------------------------------------


def test_failure_patterns_recognize_addon_incompatible():
    lines = [
        "[godot-mcp] [warning] Addon version gate failed — refusing readiness "
        '{"reason":"unsupported_major","addonVersion":"5.0.0"}',
        "[godot-mcp] [warning] Addon incompatible — refusing readiness",
    ]
    for line in lines:
        codes = [code for code, pattern in tdc.PROXY_FAILURE_PATTERNS
                 if pattern.search(line)]
        assert "addon_incompatible" in codes, f"{line!r} 未被单列为 addon_incompatible"
        assert "error" not in codes, f"{line!r} 不应落入通用 error 码"


def test_failure_patterns_still_catch_generic_error():
    line = "2026-12-02T00:00:00Z [godot-mcp] [error] genuine failure"
    codes = [code for code, pattern in tdc.PROXY_FAILURE_PATTERNS
             if pattern.search(line)]
    assert "error" in codes


def test_scan_launcher_failures_counts_addon_incompatible(tmp_path, monkeypatch):
    import datetime
    today = datetime.datetime.now(datetime.timezone.utc)
    log = tmp_path / "godot-mcp-launcher-Bachi.log"
    stamp = today.strftime("%Y-%m-%dT%H:%M:%SZ")
    log.write_text(
        f"{stamp} [godot-mcp] [warning] Addon version gate failed — refusing readiness\n"
        f"{stamp} [godot-mcp] [warning] Addon incompatible — refusing readiness\n"
        f"{stamp} [godot-mcp] [error] unrelated failure\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("Bachi", str(tmp_path), str(log))])
    daily = tdc.scan_launcher_failures(today)
    codes = daily["Bachi"]
    assert codes["addon_incompatible"] == 2
    assert codes["error"] == 1
