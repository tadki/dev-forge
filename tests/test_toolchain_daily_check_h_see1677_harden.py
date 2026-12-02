"""SEE-1677 §SPEC-016 hardener (PR-d2): 判别力补强 — 只补行为断言。

覆盖既有 34 例的判别力缺口：
  - main() 的 dim_h() 接线（此前无用例经过 main，删行/挪位/重复调用不可见）
  - dim_h 的小结状态三态（section 状态此前无断言）
  - h1_unknown 的取证失败原文（rc 原文 / timed out 进 message）
  - 空日志文件 = 证据缺失（不当作通过；防「空文件当 clean」回归）
  - H1/H2/H3 超时与截断上界的契约值（§SPEC-012 判据语义的数值锚）
测试只断言行为（findings/dim_summary/report JSON），与机器无关（HOME 换空
目录 + PYTHONPATH 指向用户 site-packages 仍全过）。
"""

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

TOOLCHAIN_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "toolchain")
REPO_ROOT = os.path.dirname(TOOLCHAIN_DIR)
SCRIPT = os.path.join(TOOLCHAIN_DIR, "toolchain_daily_check.py")
sys.path.insert(0, TOOLCHAIN_DIR)

import toolchain_daily_check as tdc  # noqa: E402

FIXTURE_CANONICAL = "/see1677-fixture/tools/godot-mcp"
FIXTURE_KOL_ROOT = "/see1677-fixture/kol-service"
FIXTURE_HOOK_LIB = "/see1677-fixture/hooks/godot-mcp-launch-path.lib.sh"


@pytest.fixture(autouse=True)
def _pin_module_constants(monkeypatch):
    """钉模块常量到夹具值（与 h 文件同口径），不触真实机器路径。"""
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT", FIXTURE_CANONICAL)
    monkeypatch.setattr(tdc, "KOL_CHECKOUT_ROOT", FIXTURE_KOL_ROOT)
    monkeypatch.setattr(tdc, "HOOK_LAUNCH_PATH_LIB", FIXTURE_HOOK_LIB)
    monkeypatch.delenv("SEE1677_FAKE_LAUNCH_PATH", raising=False)


def _make_checker(report_dir):
    return tdc.DailyCheck(argparse.Namespace(report_dir=str(report_dir)))


@pytest.fixture()
def checker(tmp_path):
    return _make_checker(tmp_path)


def _init_release_repo(tmp_path):
    """本地 release 分支仓（自带 user 配置），供 HEAD 取证。"""
    work = tmp_path / "work"
    subprocess.run(["git", "init", "-q", "-b", "release", str(work)], check=True)
    for opt, val in (("user.email", "t@t"), ("user.name", "T")):
        subprocess.run(["git", "-C", str(work), "config", opt, val], check=True)
    (work / "f.txt").write_text("x", encoding="utf-8")
    subprocess.run(["git", "-C", str(work), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(work), "commit", "-q", "-m", "init"], check=True)
    return str(work)


def _finding(checker, code):
    return next(f for f in checker.findings if f["code"] == code)


# --- dim_h 小结状态三态（section 状态此前无断言） -----------------------------


def test_dim_summary_is_redline_when_canonical_missing(checker, tmp_path):
    tdc.CANONICAL_GODOT_MCP_ROOT = str(tmp_path / "does-not-exist")
    checker.dim_h()
    assert checker.dim_summary["H"]["status"] == tdc.REDLINE
    assert checker.dim_summary["H"]["details"], "H 小结 details 不应为空"
    assert checker.dim_summary["H"]["details"][0].startswith("规范检出:")


def test_dim_summary_is_warn_when_head_diverged(checker, tmp_path, monkeypatch):
    tdc.CANONICAL_GODOT_MCP_ROOT = _init_release_repo(tmp_path)
    monkeypatch.setattr(tdc.DailyCheck, "_fetch_remote_release_head",
                        lambda self, root: "0" * 40)
    checker.dim_h()
    assert checker.dim_summary["H"]["status"] == tdc.WARN


def test_dim_summary_is_ok_when_all_clear(checker, tmp_path, monkeypatch):
    tdc.CANONICAL_GODOT_MCP_ROOT = str(tmp_path / "unused")
    monkeypatch.setattr(tdc.DailyCheck, "_check_h1_canonical_checkout",
                        lambda self, dim: None)
    monkeypatch.setattr(tdc.DailyCheck, "_check_h2_hooks_resolve_canonical",
                        lambda self, dim: None)
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    today = datetime.now(timezone.utc).date().isoformat()
    log_file = tmp_path / "launcher.log"
    # 当日行但不含生产子模块路径 → 可读、零命中 → h3_clean
    log_file.write_text(f"{today}T00:00:00Z plain startup line\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("main", str(tmp_path), str(log_file))])
    checker.dim_h()
    assert checker.dim_summary["H"]["status"] == tdc.OK


# --- h1_unknown 的取证失败原文进 message（诊断契约此前无断言） ----------------


def test_h1_unreachable_remote_message_carries_rc_text(checker, tmp_path):
    work = _init_release_repo(tmp_path)
    tdc.CANONICAL_GODOT_MCP_ROOT = work
    subprocess.run(["git", "-C", work, "remote", "add", "origin",
                    "/tmp/see1677-nonexistent-origin-XXXX"], check=True)
    checker.dim_h()
    msg = _finding(checker, "h1_unknown")["message"]
    assert "rc=128" in msg, f"取证失败原文应带 rc 原文: {msg}"


def test_h1_timeout_message_carries_timed_out(checker, tmp_path, monkeypatch):
    work = _init_release_repo(tmp_path)
    subprocess.run(["git", "-C", work, "remote", "add", "origin",
                    "/tmp/see1677-nonexistent-origin-YYYY"], check=True)
    tdc.CANONICAL_GODOT_MCP_ROOT = work
    monkeypatch.setattr(tdc, "H1_REMOTE_TIMEOUT_S", 0)
    checker.dim_h()
    msg = _finding(checker, "h1_unknown")["message"]
    assert "timed out" in msg, f"超时原文应进 message: {msg}"


# --- 空日志文件 = 证据缺失（不当作通过；防「空文件当 clean」回归） -------------


def test_h3_empty_log_file_is_unknown_not_clean(checker, tmp_path, monkeypatch):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    log_file = tmp_path / "launcher.log"
    log_file.write_text("", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("main", str(tmp_path), str(log_file))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN
    assert "h3_clean" not in codes


def test_h3_no_log_sources_is_unknown_not_clean(checker, monkeypatch):
    """无任何日志源 = 日志证据缺失；进程通道可用也不得当作通过。"""
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN
    assert "h3_clean" not in codes


def test_real_cmdline_scan_counts_and_excludes(checker, tmp_path, monkeypatch):
    """PROC_DIR 指向夹具 → 真实 _iter_live_cmdlines 全路径被测：
    控制面入口计入；/tmp 副本、自身 pid、非数字目录、超长截断、不可读
    cmdline 各形态排除。哑进程 = 夹具文件，无真实进程。"""
    procdir = tmp_path / "proc"
    kol = str(tdc.KOL_CHECKOUT_ROOT).rstrip("/")
    launcher = kol + "/addons/godot_mcp/launch/godot-mcp-launcher.sh"

    def _entry(name, cmdline_bytes):
        d = procdir / name
        d.mkdir(parents=True)
        (d / "cmdline").write_bytes(cmdline_bytes)

    counted_pid = 41001
    _entry(str(counted_pid), f"bash {launcher}\x00".encode())
    _entry("41002", f"bash /tmp/see1677-sandbox/addons/godot_mcp/launch/godot-mcp-launcher.sh\x00".encode())
    _entry(str(os.getpid()), f"bash {launcher}\x00".encode())
    _entry("not-a-pid", f"bash {launcher}\x00".encode())
    _entry("41003", ("x" * 4096 + f"bash {launcher}").encode())
    stale = procdir / "41004"
    stale.mkdir(parents=True)
    (stale / "cmdline").write_bytes(f"bash {launcher}\x00".encode())
    os.chmod(stale / "cmdline", 0o000)

    monkeypatch.setattr(tdc, "PROC_DIR", str(procdir))
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker.dim_h()

    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_live_processes") == tdc.WARN
    msg = _finding(checker, "h3_live_processes")["message"]
    assert str(counted_pid) in msg, f"计入的 pid 应出现在报文: {msg}"
    assert "41002" not in msg, "/tmp 副本形态不得计入"
    assert "41003" not in msg, "超 4096 字节被截断的命令行不得计入"
    assert str(os.getpid()) not in msg, "自身进程不得计入"


# --- H1/H2/H3 上界契约值（§SPEC-012 判据语义的数值锚） ------------------------


def test_gate_bounds_contract_values():
    assert tdc.H1_REMOTE_TIMEOUT_S == 15
    assert tdc.H2_SUBPROCESS_TIMEOUT_S == 10
    assert tdc.H3_CMDLINE_MAX_BYTES == 4096


def test_target_repo_root_env_feeds_kol_constant(tmp_path):
    """TARGET_REPO_ROOT 环境变量按名喂给 KOL_CHECKOUT_ROOT（导入期读取）。
    变量名改坏时回退到生产默认路径——本断言在子进程里按名核对。"""
    pin = str(tmp_path / "see1677-kol-pin")
    code = (
        "import sys\n"
        f"sys.path.insert(0, {TOOLCHAIN_DIR!r})\n"
        "import toolchain_daily_check as t\n"
        "print(t.KOL_CHECKOUT_ROOT)\n"
    )
    env = dict(os.environ)
    env["TARGET_REPO_ROOT"] = pin
    proc = subprocess.run([sys.executable, "-I", "-c", code], env=env,
                          capture_output=True, text=True, timeout=60, check=True)
    assert proc.stdout.strip() == pin, (
        f"TARGET_REPO_ROOT 未按名喂给 KOL_CHECKOUT_ROOT: got {proc.stdout.strip()!r}")


def test_real_proc_enumeration_yields_entries():
    """默认 PROC_DIR（不改）下真 /proc 枚举在任意 Linux 上至少能枚举到
    本会话之外的进程；pid 皆为数字。/proc 常量被改坏时本用例变红。"""
    entries = list(tdc._iter_live_cmdlines())
    assert entries is not None, "真 /proc 上枚举不得返回 None 哨兵"
    assert len(entries) >= 1, "任意 Linux 至少存在本进程之外的进程"
    for pid, _cmdline in entries:
        assert isinstance(pid, int) and pid > 0


# --- main() 的 dim_h 接线（此前无用例经过 main；删行/挪位/重复调用不可见） -----


def test_main_report_wires_dim_h(tmp_path):
    """端到端：沙箱锚定全部落点后跑真 main()（--json），H 维以 warn 状态
    出现在报告 dims 里（规范检出指向空目录 → h1_unknown；无红线）。
    删行/挪到 build_report 之后/重复调用 dim_g 都会让 H 缺席或状态改变。"""
    home = tmp_path / "home"
    canonical = tmp_path / "canonical"
    kol = tmp_path / "kol"
    reports = tmp_path / "reports"
    for d in (home, canonical, kol, reports):
        d.mkdir(parents=True)
    env = dict(os.environ)
    env["HOME"] = str(home)
    env["GODOT_MCP_CANONICAL_ROOT"] = str(canonical)
    env["TARGET_REPO_ROOT"] = str(kol)
    env.pop("SEE1677_FAKE_LAUNCH_PATH", None)
    proc = subprocess.run(
        [sys.executable, SCRIPT, "--no-net", "--json",
         "--report-dir", str(reports)],
        cwd=REPO_ROOT, env=env, capture_output=True, text=True, timeout=120)
    report = json.loads(proc.stdout)
    assert "H" in report.get("dimensions", {}), (
        f"main() 未接线 dim_h: dims keys = {sorted(report.get('dimensions', {}))}")
    assert report["dimensions"]["H"]["status"] == tdc.WARN
    assert all(r.get("dim") != "H" for r in report.get("redlines", [])), (
        "沙箱夹具下 H 维不应产生红线")
