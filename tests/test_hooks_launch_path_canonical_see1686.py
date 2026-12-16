"""§SPEC-014 (SEE-1686 PR-d3, 拆库一期 S4): 钩子 launch 解析只认规范检出。

判别性测试 5（方案 V-16/V-45）：规范检出缺失时 mcp_launch_script 返回 1、
不输出任何子模块路径、stderr 有告警——宿主树带完整子模块挂载也不回退。
规范检出现在时解析结果指向规范检出，即使宿主树同样带子模块挂载。

目标 3 钉住：日检 H2 source 仓库内的真实解析库（非桩），规范检出夹具
就位时 h2_canonical 判 ok——D3 部署后日检「钩子解析」一项无需再改自动转
通过；规范检出缺失时报「未知」且嵌入解析库的 stderr 告警（V-16 日检观察）。

夹具 git 远端一律本地 bare 仓 / 纯文件树，无网络；路径全部来自 tmp_path
与被测仓自身，HOME 指向空目录同样可跑。
"""

import argparse
import os
import shlex
import subprocess
import sys

import pytest

TOOLCHAIN_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "toolchain")
REPO_ROOT = os.path.dirname(TOOLCHAIN_DIR)
ASSETS_ROOT = os.environ.get("DEVFORGE_ASSETS_ROOT", os.path.join(os.path.expanduser("~"), "tools", "dev-forge-assets"))
sys.path.insert(0, TOOLCHAIN_DIR)

import toolchain_daily_check as tdc  # noqa: E402

REAL_HOOK_LIB = os.path.join(ASSETS_ROOT, "hooks", "scripts", "godot-mcp-launch-path.lib.sh")

LAUNCH_TOOL = "godot-mcp-launcher.sh"


def _make_checker(report_dir):
    return tdc.DailyCheck(argparse.Namespace(report_dir=str(report_dir)))


def resolve_with_lib(lib, name, host_root, canonical_root):
    """按钩子的实际用法调用解析库：source 后调用，显式传宿主 root（V-04 形式）。"""
    env = dict(os.environ)
    if canonical_root is None:
        env.pop("GODOT_MCP_CANONICAL_ROOT", None)
    else:
        env["GODOT_MCP_CANONICAL_ROOT"] = canonical_root
    script = "source %s && mcp_launch_script %s %s" % (
        shlex.quote(lib), shlex.quote(name), shlex.quote(host_root))
    return subprocess.run(["bash", "-c", script], capture_output=True,
                          text=True, timeout=10, env=env)


def _plant_launch_tool(launch_dir):
    """在 launch/ 下放置同名可执行工具（规范检出与宿主子模块夹具共用）。"""
    launch_dir.mkdir(parents=True)
    tool = launch_dir / LAUNCH_TOOL
    tool.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    tool.chmod(0o755)


@pytest.fixture()
def canonical_checkout(tmp_path):
    """规范检出夹具：<tmp>/tools/godot-mcp，launch/ 下有可执行工具。"""
    root = tmp_path / "tools" / "godot-mcp"
    _plant_launch_tool(root / "launch")
    return str(root)


@pytest.fixture()
def kol_with_submodule(tmp_path):
    """宿主夹具：完整子模块挂载 addons/godot_mcp/launch（含同名可执行工具）。

    用于证明「只认规范检出」：宿主子模块在位也绝不回退（判别性测试 5）。
    """
    root = tmp_path / "kol-service"
    _plant_launch_tool(root / "addons" / "godot_mcp" / "launch")
    return str(root)


# --- 解析库行为（真实库，V-16 / V-45 判别性测试 5） --------------------------


def test_canonical_wins_over_host_submodule(canonical_checkout,
                                            kol_with_submodule):
    """规范检出与宿主子模块同时在位 → 解析规范检出，绝不返回子模块路径。"""
    proc = resolve_with_lib(REAL_HOOK_LIB, LAUNCH_TOOL, kol_with_submodule,
                            canonical_checkout)
    assert proc.returncode == 0, proc.stderr
    resolved = proc.stdout.strip()
    assert resolved == os.path.join(canonical_checkout, "launch", LAUNCH_TOOL), \
        "宿主子模块在位时仍必须解析规范检出: %r" % resolved
    assert "addons/godot_mcp" not in resolved


def test_canonical_missing_returns_1_without_submodule_path(
        tmp_path, kol_with_submodule):
    """V-16/V-45 核心：规范检出缺失 → rc 1、stdout 无任何路径、stderr 告警。

    宿主树带完整子模块挂载（含同名可执行工具）也不得回退——这是拆库一期
    回滚顺序（先退 D3 部署、最后才能删规范检出）的机器判据（方案 §4.2）。
    规范检出根经夹具指向不存在的沙箱路径（「删除规范检出」的夹具等价形），
    不依赖机器真实状态。
    """
    proc = resolve_with_lib(REAL_HOOK_LIB, LAUNCH_TOOL, kol_with_submodule,
                            str(tmp_path / "tools" / "godot-mcp"))
    assert proc.returncode == 1
    assert proc.stdout.strip() == "", \
        "解析失败时 stdout 不得输出任何路径（含子模块路径）: %r" % proc.stdout
    assert "addons/godot_mcp" not in proc.stdout
    assert proc.stderr.strip(), "规范检出缺失时 stderr 必须有告警"
    assert "addons/godot_mcp" not in proc.stderr


def test_canonical_missing_warning_names_canonical_dir(
        tmp_path, monkeypatch, kol_with_submodule):
    """stderr 告警必须指认缺失的规范检出 launch 目录，可定位可行动；
    无 env 覆盖时默认根为 $HOME/tools/godot-mcp（HOME 指向空目录即可验证）。"""
    empty_home = tmp_path / "empty-home"
    empty_home.mkdir()
    monkeypatch.setenv("HOME", str(empty_home))
    proc = resolve_with_lib(REAL_HOOK_LIB, LAUNCH_TOOL, kol_with_submodule,
                            None)
    expected_default = os.path.join(str(empty_home), "tools", "godot-mcp",
                                    "launch")
    assert expected_default in proc.stderr, proc.stderr


def test_call_form_keeps_explicit_host_positional(canonical_checkout):
    """V-04：4 处调用形式不变——第二参数（宿主 root）仍被接受；省略亦可。"""
    proc = resolve_with_lib(REAL_HOOK_LIB, LAUNCH_TOOL,
                            "/nonexistent-host-root", canonical_checkout)
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.strip() == os.path.join(
        canonical_checkout, "launch", LAUNCH_TOOL)
    script = "source %s && mcp_launch_script %s" % (
        shlex.quote(REAL_HOOK_LIB), shlex.quote(LAUNCH_TOOL))
    env = dict(os.environ)
    env["GODOT_MCP_CANONICAL_ROOT"] = canonical_checkout
    bare = subprocess.run(["bash", "-c", script], capture_output=True,
                          text=True, timeout=10, env=env)
    assert bare.returncode == 0, bare.stderr
    assert bare.stdout.strip() == os.path.join(
        canonical_checkout, "launch", LAUNCH_TOOL)


def test_mcp_launch_dir_missing_returns_1(tmp_path):
    """解析库的分目录层契约：规范检出缺失 → rc 1、stdout 空、stderr 告警。

    mcp_launch_script 的降级依赖这一层返回非零（`dir="$(mcp_launch_dir)" || return 1`），
    故直接钉住它，不经 mcp_launch_script 转一手。
    """
    script = "source %s && mcp_launch_dir" % shlex.quote(REAL_HOOK_LIB)
    env = dict(os.environ)
    env["GODOT_MCP_CANONICAL_ROOT"] = str(tmp_path / "no-such-canonical")
    proc = subprocess.run(["bash", "-c", script], capture_output=True,
                          text=True, timeout=10, env=env)
    assert proc.returncode == 1
    assert proc.stdout.strip() == "", \
        "解析失败时 stdout 不得输出任何路径: %r" % proc.stdout
    assert "规范检出缺失" in proc.stderr, proc.stderr


def test_mcp_launch_script_non_executable_returns_1(tmp_path):
    """同名文件存在但不可执行 → rc 1、stdout 空（解析只认可执行工具）。"""
    launch = tmp_path / "tools" / "godot-mcp" / "launch"
    launch.mkdir(parents=True)
    tool = launch / LAUNCH_TOOL
    tool.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    tool.chmod(0o644)
    proc = resolve_with_lib(REAL_HOOK_LIB, LAUNCH_TOOL, "/nonexistent-host-root",
                            str(tmp_path / "tools" / "godot-mcp"))
    assert proc.returncode == 1
    assert proc.stdout.strip() == "", \
        "不可执行工具不得被解析为可执行路径: %r" % proc.stdout


# --- 目标 3：日检 H2 经真实解析库自动转 ok（D3 后无需再改） ------------------


@pytest.fixture()
def h_dim_sandbox(tmp_path, monkeypatch, canonical_checkout, kol_with_submodule):
    """H 维沙箱：真实解析库 + 夹具规范检出/宿主；H1 远端头与 H3 证据钉死，
    使 dim_h 的判定只随 H2 的解析结果移动。"""
    monkeypatch.setattr(tdc, "HOOK_LAUNCH_PATH_LIB", REAL_HOOK_LIB)
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT", canonical_checkout)
    monkeypatch.setattr(tdc, "KOL_CHECKOUT_ROOT", kol_with_submodule)
    # 解析库在 bash 子进程里运行，规范检出根经同一 env 约定指向沙箱夹具
    # （日检 H 维口径：测试/夹具经 GODOT_MCP_CANONICAL_ROOT 覆盖）。
    monkeypatch.setenv("GODOT_MCP_CANONICAL_ROOT", canonical_checkout)
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    baseline_log = tmp_path / "godot-mcp-launcher-baseline.log"
    baseline_log.write_text("baseline line without timestamp\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("baseline", str(tmp_path), str(baseline_log))])
    # H1 的远端头钉死为常量：规范检出夹具是纯文件树，rev-parse 会失败 →
    # H1 报 h1_unknown 告警，与本用例的 H2 判定互不干扰。
    monkeypatch.setattr(tdc.DailyCheck, "_fetch_remote_release_head",
                        lambda self, root: "a" * 40)
    return _make_checker(tmp_path / "report")


def test_daily_check_h2_flips_ok_via_real_lib(h_dim_sandbox):
    """目标 3 钉住：真实解析库 + 规范检出具足 → h2_canonical 判 ok。

    宿主夹具带完整子模块挂载，证明判定来自解析库指向规范检出，
    不来自宿主子模块消失——D3 部署后日检此项无需再改。
    """
    h_dim_sandbox.dim_h()
    codes = {f["code"]: f["level"] for f in h_dim_sandbox.findings}
    assert codes.get("h2_canonical") == tdc.OK
    assert "h2_legacy_path" not in codes


def test_daily_check_h2_missing_canonical_is_unknown_with_lib_warning(
        tmp_path, monkeypatch, kol_with_submodule):
    """V-16 日检观察：规范检出缺失 → 解析 rc 1 → h2_unknown「未知」不当作
    通过，且消息嵌入解析库的 stderr 告警（规范检出缺失）。"""
    monkeypatch.setattr(tdc, "HOOK_LAUNCH_PATH_LIB", REAL_HOOK_LIB)
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT",
                        str(tmp_path / "does-not-exist"))
    monkeypatch.setattr(tdc, "KOL_CHECKOUT_ROOT", kol_with_submodule)
    monkeypatch.setenv("GODOT_MCP_CANONICAL_ROOT",
                       str(tmp_path / "does-not-exist"))
    monkeypatch.setattr(tdc.DailyCheck, "_check_h1_canonical_checkout",
                        lambda self, dim: None)
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker = _make_checker(tmp_path / "report")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_unknown") == tdc.WARN
    assert "h2_canonical" not in codes
    msg = next(f["message"] for f in checker.findings
               if f["code"] == "h2_unknown")
    assert "规范检出缺失" in msg, "h2_unknown 消息必须嵌入解析库的 stderr 告警"
