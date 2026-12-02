"""§SPEC-014 (SEE-1686 PR-d3 返修, 拆库一期 S4): 日检 A 维 launch 读点只认规范检出。

load_ports_table（agent-ports.json）与 _load_launcher_text（godot-mcp-launcher.sh）
改锚规范检出 ~/tools/godot-mcp/launch——宿主树带完整子模块挂载也不读（判别：
夹具里子模块挂载放一份内容不同的同名文件，读到的必须是规范检出的那份）。
A 维判定语义不变：env 契约检查、缺失降级路径均照旧；.mcp.json / project.godot /
侧车仍属 KOL 服务检出，H3 探测子模块残留不变——本文件不触它们。

夹具全部来自 tmp_path 与被测仓自身，无网络，HOME 指向空目录同样可跑。
"""

import argparse
import json
import os
import sys

import pytest

TOOLCHAIN_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "toolchain")
REPO_ROOT = os.path.dirname(TOOLCHAIN_DIR)
sys.path.insert(0, TOOLCHAIN_DIR)

import toolchain_daily_check as tdc  # noqa: E402

CANONICAL_MARKER = "# canonical-fixture-launcher"


def _make_checker(report_dir):
    return tdc.DailyCheck(argparse.Namespace(report_dir=str(report_dir)))


@pytest.fixture()
def canonical_tree(tmp_path):
    """规范检出夹具：launch/ 下有端口表与带完整 env 契约的 launcher。"""
    launch = tmp_path / "tools" / "godot-mcp" / "launch"
    launch.mkdir(parents=True)
    ports = {"agents": {"Alpha": {"port": 6551}, "Beta": {"port": 6552}}}
    (launch / "agent-ports.json").write_text(
        json.dumps(ports), encoding="utf-8")
    launcher = launch / "godot-mcp-launcher.sh"
    launcher.write_text(
        "#!/usr/bin/env bash\n%s\n"
        "KOL_AGENT_NAME=\"${KOL_AGENT_NAME:-}\"\n"
        "GODOT_PORT=\"${GODOT_PORT:-}\"\n"
        "GODOT_HOST=\"${GODOT_HOST:-}\"\n" % CANONICAL_MARKER,
        encoding="utf-8")
    return str(tmp_path / "tools" / "godot-mcp")


@pytest.fixture()
def kol_with_submodule(tmp_path):
    """宿主夹具：子模块挂载放内容不同的同名文件（判别器）。

    端口表只有 Decoy；launcher 缺 GODOT_HOST 契约键——若读到子模块那份，
    端口表判到 Decoy、A2 会报缺 env 契约。
    """
    launch = tmp_path / "kol-service" / "addons" / "godot_mcp" / "launch"
    launch.mkdir(parents=True)
    ports = {"agents": {"Decoy": {"port": 6550}}}
    (launch / "agent-ports.json").write_text(
        json.dumps(ports), encoding="utf-8")
    (launch / "godot-mcp-launcher.sh").write_text(
        "#!/usr/bin/env bash\nKOL_AGENT_NAME=x\nGODOT_PORT=x\n",
        encoding="utf-8")
    return str(tmp_path / "kol-service")


@pytest.fixture(autouse=True)
def _pin_roots(monkeypatch, canonical_tree, kol_with_submodule):
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT", canonical_tree)
    monkeypatch.setattr(tdc, "KOL_CHECKOUT_ROOT", kol_with_submodule)


def _canonical():
    return str(tdc.CANONICAL_GODOT_MCP_ROOT)


# --- 端口表读点 --------------------------------------------------------------


def test_ports_table_reads_canonical_even_with_submodule_mount(tmp_path):
    """宿主子模块挂载在位也必须读规范检出的端口表（判别：Decoy 不得出现）。"""
    agents, path = _make_checker(tmp_path).load_ports_table()
    assert "Alpha" in agents, "必须读到规范检出夹具的端口表: %r" % agents
    assert "Beta" in agents
    assert "Decoy" not in agents, "读到宿主子模块挂载了: %r" % agents
    assert path.startswith(_canonical() + os.sep), path


def test_ports_table_missing_canonical_reports_canonical_path(
        tmp_path, monkeypatch):
    """规范检出缺失 → 端口表空，且报告的缺失路径是规范检出（不是子模块挂载）。"""
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT",
                        str(tmp_path / "does-not-exist"))
    agents, path = _make_checker(tmp_path).load_ports_table()
    assert agents == {}
    assert path.startswith(str(tmp_path / "does-not-exist") + os.sep), path


# --- launcher 文本读点 -------------------------------------------------------


def test_launcher_text_reads_canonical_even_with_submodule_mount(tmp_path):
    """A2 env 契约读规范检出的 launcher：子模块挂载的缺键副本不得被读到。"""
    issues = []
    text = _make_checker(tmp_path)._load_launcher_text("A", issues)
    assert text is not None, "规范检出的 launcher 必须可读到"
    assert CANONICAL_MARKER in text, "读到的是宿主子模块挂载的副本"
    assert issues == [], \
        "规范检出 launcher 契约完整，A2 不得报缺 env: %r" % issues


def test_launcher_missing_records_input_missing_under_canonical(
        tmp_path, monkeypatch):
    """规范检出缺失 → input_missing 记录的是规范检出路径（不是子模块挂载）。"""
    missing_root = str(tmp_path / "does-not-exist")
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT", missing_root)
    checker = _make_checker(tmp_path / "report")
    issues = []
    text = checker._load_launcher_text("A", issues)
    assert text is None
    expected = os.path.join(missing_root, tdc.CANONICAL_LAUNCH_DIR_REL,
                            "godot-mcp-launcher.sh")
    recorded = [str(p) for p in checker.input_missing]
    assert expected in recorded, \
        "缺失必须记录规范检出的 launcher 路径 %s: %r" % (expected, recorded)
    assert not any("addons/godot_mcp" in p for p in recorded), \
        "缺失路径不得来自宿主子模块挂载: %r" % recorded
