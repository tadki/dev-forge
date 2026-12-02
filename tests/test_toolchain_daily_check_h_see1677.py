"""§SPEC-012 + §SPEC-029 (SEE-1677 PR-d2): 日检新增三项 + addon_incompatible 失败码。

H1 规范检出存在且 HEAD == 远端 release 头（带超时上界）；缺失 = 红线；
    HEAD 不一致 = 告警；远端头取不到 = 「未知」告警（不当作通过）。
H2 钩子解析结果指向规范检出：日检 source 钩子实际使用的
    godot-mcp-launch-path.lib.sh 并调用同一个 mcp_launch_script 解析函数。
    S4 改解析函数之前（D2 后、D3 前）的阶段性结果是告警（legacy 子模块
    路径），S4 之后自动转 ok——本文件只钉判定逻辑。
H3 只计 godot-mcp 控制面在役进程（解释器脚本落在 addons/godot_mcp/launch/
    下的 proxy、launcher、shim）；命令行参数含该路径的进程不算；
    最近 launcher 日志含该路径 → 告警；读不到证据报「未知」。
§SPEC-029 失败码分类识别 addon_incompatible（CLI 门禁拒绝日志行）。
"""

import argparse
import datetime
import os
import subprocess
import sys

import pytest

TOOLCHAIN_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "toolchain")
REPO_ROOT = os.path.dirname(TOOLCHAIN_DIR)
sys.path.insert(0, TOOLCHAIN_DIR)

import toolchain_daily_check as tdc  # noqa: E402

# 导入期捕获真实实现 — autouse 基线夹具会在测试期替掉模块属性;
# 「/proc 不可用」用例经此还原真函数, 再以 PROC_DIR 改输入走真实分支。
_REAL_ITER_CMDLINES = tdc._iter_live_cmdlines

FIXTURE_CANONICAL = "/see1677-fixture/tools/godot-mcp"
FIXTURE_KOL_ROOT = "/see1677-fixture/kol-service"
FIXTURE_HOOK_LIB = "/see1677-fixture/hooks/godot-mcp-launch-path.lib.sh"


def _canonical():
    """测试运行时的规范检出路径 = autouse fixture 钉住的夹具值。"""
    return str(tdc.CANONICAL_GODOT_MCP_ROOT)


def _kol():
    """测试运行时的 KOL 服务检出路径 = autouse fixture 钉住的夹具值。"""
    return str(tdc.KOL_CHECKOUT_ROOT).rstrip("/")


def _make_checker(report_dir):
    """单点构造被测 DailyCheck (report_dir 是唯一的构造参数)。"""
    return tdc.DailyCheck(argparse.Namespace(report_dir=str(report_dir)))


@pytest.fixture(autouse=True)
def _pin_module_constants(monkeypatch):
    """每个测试开始前把模块常量与 H2 环境变量钉到夹具值 (monkeypatch 在
    teardown 自动还原, 防测试间泄漏)。"""
    monkeypatch.setattr(tdc, "CANONICAL_GODOT_MCP_ROOT", FIXTURE_CANONICAL)
    monkeypatch.setattr(tdc, "KOL_CHECKOUT_ROOT", FIXTURE_KOL_ROOT)
    monkeypatch.setattr(tdc, "HOOK_LAUNCH_PATH_LIB", FIXTURE_HOOK_LIB)
    monkeypatch.delenv("SEE1677_FAKE_LAUNCH_PATH", raising=False)


@pytest.fixture(autouse=True)
def _safe_h3_baseline(monkeypatch, tmp_path):
    """dim_h 跑三项 — h1/h2 专项测试把 h3 钉在可取证的清洁态 (进程无命中 +
    可读且无命中的日志源), 避免真实 /proc 与日志目录噪音; h3 用例自行覆盖。"""
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    baseline_log = tmp_path / "godot-mcp-launcher-baseline.log"
    baseline_log.write_text("baseline line without timestamp\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("baseline", str(tmp_path), str(baseline_log))])


@pytest.fixture()
def h1_quiet(monkeypatch):
    """h2/h3 专项测试把 h1 检查置空 — 被测维度之外的判定不混入本用例。"""
    monkeypatch.setattr(tdc.DailyCheck, "_check_h1_canonical_checkout",
                        lambda self, dim: None)


@pytest.fixture()
def checker(tmp_path):
    return _make_checker(tmp_path)


@pytest.fixture()
def canonical_repo(tmp_path):
    root = str(tmp_path / "canonical-godot-mcp")
    os.makedirs(root, exist_ok=True)
    subprocess.run(["git", "init", "-q", "-b", "release", root],
                   capture_output=True, check=True)
    subprocess.run(["git", "-C", root, "config", "user.email", "t@t"],
                   capture_output=True, check=True)
    subprocess.run(["git", "-C", root, "config", "user.name", "T"],
                   capture_output=True, check=True)
    open(os.path.join(root, "a.txt"), "w").write("a")
    subprocess.run(["git", "-C", root, "add", "-A"],
                   capture_output=True, check=True)
    subprocess.run(["git", "-C", root, "commit", "-q", "-m", "init"],
                   capture_output=True, check=True)
    return root


# --- H1: 规范检出存在性 / 远端 HEAD 一致性 ---------------------------------


def test_h1_missing_canonical_is_redline(checker, tmp_path):
    tdc.CANONICAL_GODOT_MCP_ROOT = str(tmp_path / "does-not-exist")
    checker.dim_h()
    levels = {(f["code"], f["level"]) for f in checker.findings}
    assert ("h1_canonical_missing", tdc.FAIL) in levels
    assert checker.redlines, "缺失规范检出必须是红线"


def test_h1_head_match_is_ok(checker, canonical_repo, monkeypatch):
    tdc.CANONICAL_GODOT_MCP_ROOT = canonical_repo
    head = subprocess.run(["git", "-C", canonical_repo, "rev-parse", "HEAD"],
                          capture_output=True, text=True, check=True).stdout.strip()
    monkeypatch.setattr(tdc.DailyCheck, "_fetch_remote_release_head",
                        lambda self, root: head)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_canonical_ok") == tdc.OK


def test_h1_head_diverged_is_warn_not_redline(checker, canonical_repo, monkeypatch):
    tdc.CANONICAL_GODOT_MCP_ROOT = canonical_repo
    monkeypatch.setattr(tdc.DailyCheck, "_fetch_remote_release_head",
                        lambda self, root: "0" * 40)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_head_diverged") == tdc.WARN
    assert "h1_canonical_missing" not in codes
    assert not checker.redlines, "HEAD 不一致是告警，不得升红线"


def test_h1_remote_unavailable_is_unknown(checker, canonical_repo, monkeypatch):
    tdc.CANONICAL_GODOT_MCP_ROOT = canonical_repo
    def _raise(self, root):
        raise RuntimeError("network unreachable")
    monkeypatch.setattr(tdc.DailyCheck, "_fetch_remote_release_head", _raise)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_unknown") == tdc.WARN
    assert codes.get("h1_canonical_ok") != tdc.OK


# --- H1: 真 _fetch_remote_release_head 被测（本地 bare 仓远端） --------------
# 夹具远端清单（git remote -v 等价）: origin = <tmp>/see1677-h1-real/origin.git


@pytest.fixture()
def bare_remote_repo(tmp_path):
    """本地 bare 仓当远端 + 本地 work 仓 origin 指向 bare 仓（release 分支）。"""
    base = str(tmp_path / "see1677-h1-real")
    bare = os.path.join(base, "origin.git")
    work = os.path.join(base, "work")
    os.makedirs(base, exist_ok=True)
    subprocess.run(["git", "init", "-q", "--bare", "-b", "release", bare], check=True)
    subprocess.run(["git", "init", "-q", "-b", "release", work], check=True)
    for opt, val in [("user.email", "t@t"), ("user.name", "T")]:
        subprocess.run(["git", "-C", work, "config", opt, val], check=True)
    open(os.path.join(work, "a.txt"), "w").write("a")
    subprocess.run(["git", "-C", work, "add", "-A"], check=True)
    subprocess.run(["git", "-C", work, "commit", "-q", "-m", "init"], check=True)
    subprocess.run(["git", "-C", work, "remote", "add", "origin", bare], check=True)
    subprocess.run(["git", "-C", work, "push", "-q", "-u", "origin", "release"],
                   capture_output=True, check=True)
    return {"bare": bare, "work": work}


def test_h1_real_method_head_match_is_ok(bare_remote_repo, monkeypatch, tmp_path):
    """远端头 == HEAD → ok。"""
    work = bare_remote_repo["work"]
    tdc.CANONICAL_GODOT_MCP_ROOT = work
    checker = _make_checker(tmp_path)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_canonical_ok") == tdc.OK


def test_h1_real_method_head_diverged_is_warn(bare_remote_repo, monkeypatch, tmp_path):
    """远端前进而检出停在旧提交 → h1_head_diverged（关键场景）。"""
    work = bare_remote_repo["work"]
    tdc.CANONICAL_GODOT_MCP_ROOT = work
    # 远端推进一个提交，本地不 pull → 本地落后
    subprocess.run(["git", "-C", work, "commit", "--allow-empty", "-q", "-m", "remote-advance"],
                   capture_output=True, check=True)
    subprocess.run(["git", "-C", work, "push", "-q", "origin", "release"],
                   capture_output=True, check=True)
    subprocess.run(["git", "-C", work, "reset", "-q", "--hard", "HEAD~1"],
                   capture_output=True, check=True)
    checker = _make_checker(tmp_path)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_head_diverged") == tdc.WARN
    assert codes.get("h1_canonical_ok") != tdc.OK, \
        "远端前进而检出落后时不得判 ok"


def test_h1_real_method_remote_unreachable_is_unknown(bare_remote_repo, monkeypatch, tmp_path):
    """远端不可达 → h1_unknown（不当作通过）。"""
    work = bare_remote_repo["work"]
    tdc.CANONICAL_GODOT_MCP_ROOT = work
    # origin 指向不存在路径
    subprocess.run(["git", "-C", work, "remote", "set-url", "origin",
                    "/tmp/see1677-nonexistent-origin-XXXX"], check=True)
    checker = _make_checker(tmp_path)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_unknown") == tdc.WARN
    assert codes.get("h1_canonical_ok") != tdc.OK


def test_h1_real_method_timeout_is_unknown(bare_remote_repo, monkeypatch, tmp_path):
    """取远端头超时 → h1_unknown（不当作通过）。
    monkeypatch H1_REMOTE_TIMEOUT_S → 0 使 subprocess.run 立即 TimeoutExpired。"""
    work = bare_remote_repo["work"]
    tdc.CANONICAL_GODOT_MCP_ROOT = work
    monkeypatch.setattr(tdc, "H1_REMOTE_TIMEOUT_S", 0)
    checker = _make_checker(tmp_path)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h1_unknown") == tdc.WARN
    assert codes.get("h1_canonical_ok") != tdc.OK


# --- H2: 钩子解析（source 同一个接口，输出路径受控） ------------------------


@pytest.fixture()
def hook_lib(tmp_path):
    lib = tmp_path / "godot-mcp-launch-path.lib.sh"
    lib.write_text(
        "#!/usr/bin/env bash\n"
        "mcp_launch_script() {\n"
        '    local name="$1"\n'
        '    printf \'%s\\n\' "$SEE1677_FAKE_LAUNCH_PATH/$name"\n'
        "    return 0\n"
        "}\n", encoding="utf-8")
    tdc.HOOK_LAUNCH_PATH_LIB = str(lib)
    return str(lib)


def test_h2_legacy_submodule_path_is_warn(h1_quiet, checker, hook_lib, monkeypatch):
    monkeypatch.setenv("SEE1677_FAKE_LAUNCH_PATH",
                       _kol() + "/addons/godot_mcp/launch")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_legacy_path") == tdc.WARN
    assert "h2_canonical" not in codes


def test_h2_canonical_path_is_ok(h1_quiet, checker, hook_lib, monkeypatch):
    monkeypatch.setenv("SEE1677_FAKE_LAUNCH_PATH", _canonical() + "/launch")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_canonical") == tdc.OK
    assert "h2_legacy_path" not in codes


def test_h2_resolution_failure_is_unknown_not_ok(h1_quiet, checker, hook_lib, tmp_path):
    failing = tmp_path / "failing-lib.sh"
    failing.write_text("#!/usr/bin/env bash\nmcp_launch_script() { return 1; }\n",
                       encoding="utf-8")
    tdc.HOOK_LAUNCH_PATH_LIB = str(failing)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_unknown") == tdc.WARN
    assert "h2_canonical" not in codes
    assert "h2_legacy_path" not in codes


def test_h2_missing_lib_is_unknown(h1_quiet, checker, tmp_path):
    tdc.HOOK_LAUNCH_PATH_LIB = str(tmp_path / "no-such-lib.sh")
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h2_unknown") == tdc.WARN


# --- H3: 在役进程命令行 + launcher 日志的子模块路径残留 ---------------------


def test_h3_control_plane_process_is_warn(checker, monkeypatch):
    """正例：被解释器执行的脚本落在 addons/godot_mcp/launch/ 下 → 告警。"""
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
        lambda: iter([
            (4242, "node %s" % (_kol() + "/addons/godot_mcp/launch/godot-mcp-proxy.mjs")),
            (4243, "bash %s --port 6551" % (_kol() + "/addons/godot_mcp/launch/godot-mcp-launcher.sh")),
            (4244, "node %s" % (_kol() + "/addons/godot_mcp/launch/godot-mcp-shim.mjs")),
        ]))
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_live_processes") == tdc.WARN
    msg = next(f["message"] for f in checker.findings
               if f["code"] == "h3_live_processes")
    for pid in ("4242", "4243", "4244"):
        assert pid in msg, f"control-plane pid {pid} missing"


def test_h3_argument_path_is_not_counted(checker, monkeypatch, tmp_path):
    """反例：命令行只是把路径当作参数的进程不算。"""
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
        lambda: iter([
            (500, "git diff -- %s" % (_kol() + "/addons/godot_mcp/launch/godot-mcp-proxy.mjs")),
            (501, "grep -r pattern %s" % (_kol() + "/addons/godot_mcp/launch/")),
            (502, "cat %s" % (_kol() + "/addons/godot_mcp/launch/godot-mcp-launcher.sh")),
            (503, "bash %s/launch/godot-mcp-launcher.sh" % _canonical()),
        ]))
    clean_log = tmp_path / "godot-mcp-launcher-clean.log"
    clean_log.write_text("2026-12-02T00:00:00Z clean\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
        lambda: [("clean", str(tmp_path), str(clean_log))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_clean") == tdc.OK, \
        "参数含路径的进程不应触发 h3_live_processes"
    assert "h3_live_processes" not in codes


def test_h3_launcher_log_with_submodule_path_is_warn(checker, monkeypatch, tmp_path):
    today_str = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    log = tmp_path / "godot-mcp-launcher-Bachi.log"
    log.write_text(f"{today_str}T00:00:00Z normal line\n"
                   f"{today_str}T00:01:00Z using "
                   + _kol() + "/addons/godot_mcp/launch/env.sh\n",
                   encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("Bachi", str(tmp_path), str(log))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_launcher_logs") == tdc.WARN


def test_h3_clean_environment_is_ok(checker, monkeypatch, tmp_path):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
        lambda: iter([(500, "bash %s/launch/godot-mcp-launcher.sh" % _canonical())]))
    log = tmp_path / "godot-mcp-launcher-clean.log"
    log.write_text("2026-12-02T00:00:00Z clean\n", encoding="utf-8")
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("clean", str(tmp_path), str(log))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_clean") == tdc.OK


def test_h3_no_evidence_is_unknown_not_ok(checker, monkeypatch):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: None)
    monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN
    assert codes.get("h3_clean") != tdc.OK


def test_h3_missing_log_file_is_unknown(checker, monkeypatch, tmp_path):
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
        lambda: iter([(600, "bash %s/launch/godot-mcp-launcher.sh" % _canonical())]))
    monkeypatch.setattr(tdc, "launcher_log_sources",
        lambda: [("Bachi", str(tmp_path), str(tmp_path / "gone.log"))])
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN


# --- §SPEC-029: 失败码分类认得 addon_incompatible ---------------------------


def test_failure_patterns_recognize_addon_incompatible():
    lines = [
        "[godot-mcp] [warning] Addon version gate failed — refusing readiness "
        '{"reason":"unsupported_major","addonVersion":"5.0.0"}',
        "[godot-mcp] [warning] Addon incompatible — refusing readiness",
    ]
    for line in lines:
        codes = [code for code, pattern in tdc.PROXY_FAILURE_PATTERNS
                 if pattern.search(line)]
        assert "addon_incompatible" in codes, f"{line!r} 未被单列"
        assert "error" not in codes, f"{line!r} 不应落入通用 error 码"


def test_failure_patterns_still_catch_generic_error():
    line = "2026-12-02T00:00:00Z [godot-mcp] [error] genuine failure"
    codes = [code for code, pattern in tdc.PROXY_FAILURE_PATTERNS
             if pattern.search(line)]
    assert "error" in codes


def test_scan_launcher_failures_counts_addon_incompatible(tmp_path, monkeypatch):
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


# --- H3 进程判定分类（目标 3 + LOW：绝对路径解释器 / server CLI / 排除项 / - 选项）


def _h3_only_checker(monkeypatch, tmp_path, cmdlines, log_lines=None):
    """钉住 H3 单项环境：指定进程命令行 + 可控日志行，h1/h2 不干扰。"""
    monkeypatch.setattr(tdc.DailyCheck, "_check_h1_canonical_checkout",
                        lambda self, dim: None)
    monkeypatch.setattr(tdc.DailyCheck, "_check_h2_hooks_resolve_canonical",
                        lambda self, dim: None)
    today_str = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    monkeypatch.setattr(tdc, "_iter_live_cmdlines",
                        lambda: iter(list(enumerate(cmdlines, start=100))))
    if log_lines is None:
        monkeypatch.setattr(tdc, "launcher_log_sources", lambda: [])
    else:
        log = tmp_path / "godot-mcp-launcher-T.log"
        log.write_text("".join(log_lines), encoding="utf-8")
        monkeypatch.setattr(tdc, "launcher_log_sources",
                            lambda: [("T", str(tmp_path), str(log))])
    checker = _make_checker(tmp_path)
    return checker





def test_h3_absolute_path_interpreter_is_counted(monkeypatch, tmp_path):
    """绝对路径解释器（/usr/bin/node）执行入口脚本 → 计入。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        f"/usr/bin/node {_kol()}/addons/godot_mcp/launch/godot-mcp-proxy.mjs",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" in codes


def test_h3_server_cli_via_launch_is_counted(monkeypatch, tmp_path):
    """经 launch 目录拉起的 server CLI（launch/../server/dist/cli.js）→ 计入。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        f"node {_kol()}/addons/godot_mcp/launch/../server/dist/cli.js",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" in codes


def test_h3_launch_tests_scripts_not_counted(monkeypatch, tmp_path):
    """launch/tests/ 下的测试脚本 → 不计入。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        f"bash {_kol()}/addons/godot_mcp/launch/tests/scripts/test_x.sh",
        f"node {_kol()}/addons/godot_mcp/launch/tests/unit/helper.mjs",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" not in codes


def test_h3_configure_one_shot_not_counted(monkeypatch, tmp_path):
    """configure-mcp-port.sh 一次性引导 → 不计入。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        f"bash {_kol()}/addons/godot_mcp/launch/configure-mcp-port.sh",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" not in codes


def test_h3_options_between_interpreter_and_script(monkeypatch, tmp_path):
    """LOW：解释器与脚本之间夹着以 - 开头的选项也认得。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        f"node --max-old-space-size=4096 {_kol()}/addons/godot_mcp/launch/godot-mcp-proxy.mjs",
        f"/usr/bin/node --harmony {_kol()}/addons/godot_mcp/launch/godot-mcp-shim.mjs",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" in codes


def test_h3_server_cli_argument_only_not_counted(monkeypatch, tmp_path):
    """LOW：server CLI 按位置认——git diff 以 cli.js 路径为参数不计入。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        f"git diff -- {_kol()}/addons/godot_mcp/launch/../server/dist/cli.js",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" not in codes


def test_h3_tmp_sandbox_copy_not_counted(monkeypatch, tmp_path):
    """目标 2：/tmp 沙箱里的同名 launch 副本不算（非 KOL 服务检出前缀）。"""
    checker = _h3_only_checker(monkeypatch, tmp_path, [
        "node /tmp/see1677-qa-fixture/addons/godot_mcp/launch/godot-mcp-proxy.mjs",
        "bash /home/other/worktrees/see-x/KingOfLikes-Godot/addons/godot_mcp/launch/godot-mcp-launcher.sh",
    ])
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_live_processes" not in codes


# --- H3 日志当日窗口（目标 1：口径同 scan_launcher_failures）


def test_h3_log_history_only_lines_not_warn(monkeypatch, tmp_path):
    """只有历史行（昨日含路径）→ 不告警（当日无行 → clean）。"""
    yesterday = (datetime.datetime.now(datetime.timezone.utc)
                 - datetime.timedelta(days=1)).date().isoformat()
    log_lines = [
        f"{yesterday}T10:00:00Z exec {_kol()}/addons/godot_mcp/launch/godot-mcp-proxy.mjs\n",
    ]
    checker = _h3_only_checker(monkeypatch, tmp_path, [], log_lines=log_lines)
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_launcher_logs" not in codes


def test_h3_log_today_line_with_path_is_warn(monkeypatch, tmp_path):
    """当日有含生产路径的行 → 告警。"""
    today_str = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    log_lines = [
        f"{today_str}T10:00:00Z exec {_kol()}/addons/godot_mcp/launch/godot-mcp-proxy.mjs\n",
    ]
    checker = _h3_only_checker(monkeypatch, tmp_path, [], log_lines=log_lines)
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_launcher_logs" in codes


def test_h3_log_today_line_without_path_is_clean(monkeypatch, tmp_path):
    """当日有行但不含该路径 → clean。"""
    today_str = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    log_lines = [
        f"{today_str}T10:00:00Z normal startup line\n",
        f"{today_str}T10:01:00Z connected to godot\n",
    ]
    checker = _h3_only_checker(monkeypatch, tmp_path, [], log_lines=log_lines)
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_launcher_logs" not in codes
    assert "h3_clean" in codes


def test_h3_log_no_timestamp_line_not_counted(monkeypatch, tmp_path):
    """无时间戳的行不计（当日窗口口径）。"""
    today_str = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    log_lines = [
        f"{today_str}T10:00:00Z clean line\n",
        f"no timestamp {_kol()}/addons/godot_mcp/launch/godot-mcp-proxy.mjs\n",
    ]
    checker = _h3_only_checker(monkeypatch, tmp_path, [], log_lines=log_lines)
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_launcher_logs" not in codes


def test_h3_log_over_2mb_still_scanned(monkeypatch, tmp_path):
    """目标 3：超过 2MB 的日志仍被扫描到（读取上界与 _scan_day_lines 对齐 20MB）。"""
    today_str = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
    filler = "x" * 200 + "\n"
    with open(tmp_path / "godot-mcp-launcher-T.log", "w", encoding="utf-8") as fh:
        fh.write(filler * 11000)   # ~2.2MB 历史填充
        fh.write(f"{today_str}T10:00:00Z exec "
                 + _kol() + "/addons/godot_mcp/launch/godot-mcp-proxy.mjs\n")
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", lambda: iter([]))
    monkeypatch.setattr(tdc, "launcher_log_sources",
                        lambda: [("T", str(tmp_path),
                                  str(tmp_path / "godot-mcp-launcher-T.log"))])
    checker = _make_checker(tmp_path)
    checker.dim_h()
    codes = {f["code"] for f in checker.findings}
    assert "h3_launcher_logs" in codes, ">2MB 日志尾部当日行必须仍被扫描"


def test_h3_proc_unavailable_via_real_impl_is_unknown(monkeypatch, tmp_path):
    """/proc 不可用 → 进程支报「未知」——由真实实现走通（只改 PROC_DIR，
    不替换 _iter_live_cmdlines 函数本身）。生成器函数的 return None 到不了
    调用方，旧实现会误报 h3_clean。"""
    monkeypatch.setattr(tdc, "_iter_live_cmdlines", _REAL_ITER_CMDLINES)
    monkeypatch.setattr(tdc, "PROC_DIR", str(tmp_path / "no-such-proc"))
    checker = _make_checker(tmp_path)
    checker.dim_h()
    codes = {f["code"]: f["level"] for f in checker.findings}
    assert codes.get("h3_unknown") == tdc.WARN, \
        "/proc 不可用时进程支必须报未知，不得当作 clean"
    assert codes.get("h3_clean") != tdc.OK
