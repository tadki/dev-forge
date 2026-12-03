#!/usr/bin/env python3
"""SEE-1694 §SPEC-114: the architecture sweep redline delegates to KOL's vendor
verify script instead of maintaining its own manifest.

Four fixture forms against a pseudo-KOL tree + local bare upstream:
  1. consistent        -> verify exit 0            -> no findings
  2. inconsistent      -> verify exit 2 + file     -> critical naming the file
  3. evidence missing  -> script absent            -> warn (never a pass)
  4. evidence missing  -> gitlink form             -> warn
  5. evidence missing  -> upstream unreachable     -> warn (verify exit 3)
An unexpected verify exit (crash) is also missing evidence -> warn.
"""

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "autopilots"))

import architecture_sweep as sweep


STUB_SCRIPT = '''#!/usr/bin/env python3
"""Fixture vendor verify stub: implements the check/verify contract."""
import hashlib
import json
import os
import subprocess
import sys

root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if len(sys.argv) < 2 or sys.argv[1] != "verify":
    sys.exit(64)
manifest_path = os.path.join(root, "addons", "godot_mcp.vendor.json")
try:
    with open(manifest_path) as f:
        manifest = json.load(f)
except OSError as e:
    print("manifest unreadable: %s" % e)
    sys.exit(3)

upstream = manifest.get("upstream_path")
commit = manifest.get("commit", "")
if upstream:
    r = subprocess.run(["git", "-C", upstream, "cat-file", "-e", commit + "^{commit}"],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print("upstream unreachable or commit missing")
        sys.exit(3)

expected = manifest.get("files", {})
addon = os.path.join(root, "addons", "godot_mcp")
actual = {}
for base, dirs, files in os.walk(addon):
    dirs[:] = [d for d in dirs if d != ".git"]
    for name in files:
        if name == ".git":
            continue
        p = os.path.join(base, name)
        rel = os.path.relpath(p, root).replace(os.sep, "/")
        with open(p, "rb") as f:
            actual[rel] = hashlib.sha256(f.read()).hexdigest()

bad = []
for rel, sha in sorted(expected.items()):
    if rel not in actual:
        bad.append("missing: %s" % rel)
    elif actual[rel] != sha:
        bad.append("modified: %s" % rel)
for rel in sorted(actual):
    if rel not in expected:
        bad.append("unexpected: %s" % rel)
if bad:
    for line in bad:
        print(line)
    sys.exit(2)
sys.exit(0)
'''

FILES = {
    "addons/godot_mcp/plugin.cfg": '[plugin]\nname="godot_mcp"\n',
    "addons/godot_mcp/plugin.gd": "@tool\nextends EditorPlugin\n",
}


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def _build_kol_tree(tmp_path: Path, *, with_script: bool = True,
                    upstream_commit: bool = True,
                    stub_body: str | None = None) -> Path:
    """Pseudo-KOL tree: addon slice + manifest + fixture verify script +
    local bare upstream carrying the pinned commit (or not)."""
    root = tmp_path / "kol"
    for rel, text in FILES.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    upstream = tmp_path / "upstream.git"
    subprocess.run(["git", "init", "--bare", "--quiet", str(upstream)], check=True)
    sha = "0" * 40
    if upstream_commit:
        seed = tmp_path / "upstream-seed"
        seed.mkdir()
        subprocess.run(["git", "init", "--quiet", "-b", "main", str(seed)], check=True)
        subprocess.run(["git", "-C", str(seed), "config", "user.email", "t@t"], check=True)
        subprocess.run(["git", "-C", str(seed), "config", "user.name", "T"], check=True)
        (seed / "README.md").write_text("upstream\n")
        subprocess.run(["git", "-C", str(seed), "add", "."], check=True)
        subprocess.run(["git", "-C", str(seed), "commit", "-qm", "c1"], check=True)
        subprocess.run(["git", "-C", str(seed), "remote", "add", "origin", str(upstream)], check=True)
        subprocess.run(["git", "-C", str(seed), "push", "-q", "origin", "main"], check=True)
        sha = subprocess.run(
            ["git", "-C", str(seed), "rev-parse", "HEAD"],
            capture_output=True, text=True, check=True,
        ).stdout.strip()

    manifest = {
        "upstream_path": str(upstream),
        "commit": sha,
        "files": {rel: _sha(text) for rel, text in FILES.items()},
    }
    (root / "addons").mkdir(parents=True, exist_ok=True)
    (root / "addons" / "godot_mcp.vendor.json").write_text(json.dumps(manifest, indent=2))

    if with_script:
        script = root / ".dev" / "scripts" / "vendor_godot_mcp.py"
        script.parent.mkdir(parents=True, exist_ok=True)
        script.write_text(stub_body if stub_body is not None else STUB_SCRIPT)
        script.chmod(0o755)
    return root


def test_consistent_slice_yields_no_findings(tmp_path):
    root = _build_kol_tree(tmp_path)
    assert sweep.check_redline(str(root), dry_run=True) == []


def test_inconsistent_file_is_critical_and_named(tmp_path):
    root = _build_kol_tree(tmp_path)
    (root / "addons" / "godot_mcp" / "plugin.gd").write_text("tampered\n")

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    finding = findings[0]
    assert finding["severity"] == "critical"
    assert finding["file"] == "addons/godot_mcp/plugin.gd"
    assert "plugin.gd" in finding["message"]


def test_missing_verify_script_is_warn_not_pass(tmp_path):
    root = _build_kol_tree(tmp_path, with_script=False)

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "warn"
    assert "verify" in findings[0]["message"]


def test_gitlink_form_is_warn(tmp_path):
    root = _build_kol_tree(tmp_path)
    git = ["git", "-C", str(root)]
    subprocess.run(git + ["init", "-q"], check=True)
    subprocess.run(git + ["config", "user.email", "t@t"], check=True)
    subprocess.run(git + ["config", "user.name", "T"], check=True)
    subprocess.run(
        git + ["update-index", "--add", "--cacheinfo",
               "160000,%s,addons/godot_mcp" % ("a" * 40)],
        check=True,
    )

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "warn"
    assert "gitlink" in findings[0]["message"].lower()


def test_upstream_unreachable_is_warn(tmp_path):
    root = _build_kol_tree(tmp_path, upstream_commit=False)

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "warn"
    assert "verify" in findings[0]["message"]


def test_verify_timeout_is_warn(tmp_path, monkeypatch):
    """A hung verify must downgrade to a warn, never block the sweep."""
    root = _build_kol_tree(
        tmp_path,
        stub_body='#!/usr/bin/env python3\nimport time\ntime.sleep(3)\n',
    )
    monkeypatch.setattr(sweep, "VENDOR_VERIFY_TIMEOUT_S", 0.2)

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "warn"
    assert "超时" in findings[0]["message"]


def test_verify_exec_failure_is_warn(tmp_path, monkeypatch):
    """An unlaunchable verify (OSError) is missing evidence, not a pass."""
    root = _build_kol_tree(tmp_path)
    real_run = sweep.subprocess.run

    def fake_run(cmd, *args, **kwargs):
        if any("vendor_godot_mcp.py" in str(part) for part in cmd):
            raise OSError("simulated exec failure")
        return real_run(cmd, *args, **kwargs)

    monkeypatch.setattr(sweep.subprocess, "run", fake_run)

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "warn"
    assert "无法执行" in findings[0]["message"]


def test_unnamed_inconsistency_is_critical_on_dir(tmp_path):
    """Inconsistency proven without a named file still yields one critical on
    the redline dir — never silently dropped."""
    root = _build_kol_tree(
        tmp_path,
        stub_body='#!/usr/bin/env python3\nimport sys\nprint("modified")\nsys.exit(2)\n',
    )

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "critical"
    assert findings[0]["file"] == "addons/godot_mcp/"
    assert "不一致" in findings[0]["message"]


def test_unexpected_verify_exit_is_warn(tmp_path):
    """Any non-0/2 verify exit is missing evidence — warn, never a pass."""
    root = _build_kol_tree(
        tmp_path,
        stub_body='#!/usr/bin/env python3\nimport sys\nprint("boom")\nsys.exit(9)\n',
    )

    findings = sweep.check_redline(str(root), dry_run=True)

    assert len(findings) == 1
    assert findings[0]["severity"] == "warn"
    assert "exit 9" in findings[0]["message"]


def _heartbeat_summary_for(root: Path) -> str:
    """Drive the production path behind the heartbeat line: the redline findings
    flow through `_run_l0_checks` (which derives the no-evidence flag) into
    `build_heartbeat_summary` (which renders it)."""
    all_findings: list = []
    metrics: dict = {}
    redline_no_evidence, _ = sweep._run_l0_checks(
        str(root), [], fast_mode=True, dry_run=True,
        all_findings=all_findings, metrics=metrics,
    )
    return sweep.build_heartbeat_summary(len(all_findings), 0, redline_no_evidence)


def test_heartbeat_summary_surfaces_no_evidence_on_warn_forms(tmp_path):
    """§SPEC-120: a redline that could not obtain evidence must stay visible in
    the heartbeat summary — all three warn forms carry redline=no_evidence."""
    missing_script = _build_kol_tree(tmp_path / "missing", with_script=False)
    unreachable = _build_kol_tree(tmp_path / "unreachable", upstream_commit=False)
    gitlink = _build_kol_tree(tmp_path / "gitlink")
    git = ["git", "-C", str(gitlink)]
    subprocess.run(git + ["init", "-q"], check=True)
    subprocess.run(git + ["config", "user.email", "t@t"], check=True)
    subprocess.run(git + ["config", "user.name", "T"], check=True)
    subprocess.run(
        git + ["update-index", "--add", "--cacheinfo",
               "160000,%s,addons/godot_mcp" % ("a" * 40)],
        check=True,
    )

    for root in (missing_script, unreachable, gitlink):
        summary = _heartbeat_summary_for(root)
        assert "redline=no_evidence" in summary, summary


def test_heartbeat_summary_omits_no_evidence_when_redline_consistent(tmp_path):
    """§SPEC-120: a clean redline run must not be labelled as missing evidence."""
    root = _build_kol_tree(tmp_path)

    summary = _heartbeat_summary_for(root)

    assert "redline=no_evidence" not in summary
