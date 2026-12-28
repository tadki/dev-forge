#!/usr/bin/env python3
"""forge-registry 闭包与清单一致性检查（资产模型 v2 / 批 F）。

退出码 0 = 全部通过；1 = 有 FAIL。
检查项：
  1. 成员存在性：每条 ref 的 truth_files 每条都存在
  2. 闭包覆盖率：.py import / .sh source 解析到 assets 内的文件 ⊆ 该 ref truth_files
  3. 孤儿检测（WARN 级）：asset-like 文件 ⊆ union(truth_files) ∪ 豁免；孤儿 = intake 收编候选
  4. registry 一致性：proj_rel 必填（包装 kind 可缺省）+ truth_files 非空
  5. 版本树存在性（信息性，不参与退出码）
"""
from __future__ import annotations

import ast
import json
import os
import re
import sys

ASSET_KINDS = (
    "adapters", "autopilots", "hooks", "scripts", "services", "toolchain", "repo-sync", "patches",
    "agents", "skills", "registrations", "endpoints",
)
WRAPPED_KINDS = {"agent", "skill", "autopilot-registration", "mcp-endpoint"}
EXEMPT_FILES = {"README.md", "ruff.toml", "hooks/manifest.yaml", "hooks/repos.json"}
EXEMPT_PREFIXES = ("tests/", "docs/", "hooks/rules.d/", "hooks/scripts/")

SH_SOURCE_RE = re.compile(
    r"(?:^|\s)(?:source|\.)\s+(?:\"([^\"]+)\"|'([^']+)'|([^\s;]+))"
)
SH_VAR_PATTERNS = [
    ("$SCRIPT_DIR", "{dir}"),
    ("${SCRIPT_DIR}", "{dir}"),
    ("$(dirname \"${BASH_SOURCE[0]}\")", "{dir}"),
    ("$(dirname \"$0\")", "{dir}"),
    ("$(dirname \"$BASH_SOURCE\")", "{dir}"),
]


def sh_var_resolve(token: str, rel_dir: str) -> str | None:
    """把 shell 里的路径记号规约成 assets 内相对路径；解析不了 → None。"""
    t = token.strip()
    for pat, rep in SH_VAR_PATTERNS:
        t = t.replace(pat, rep)
    if "{dir}" in t:
        prefix, _, tail = t.partition("{dir}")
        if prefix.strip() == "" and tail.startswith("/"):
            tail = tail.lstrip("/")
            return os.path.normpath(os.path.join(rel_dir, tail))
        return None
    if "{HOOKS_DIR}" in t:
        return None
    if t.startswith("/"):
        return None
    if "$" in t or "`" in t:
        return None
    return os.path.normpath(os.path.join(rel_dir, t))


def py_imports(path: str) -> set[str]:
    """ast 解析 .py 的 import 模块名（顶级 + relative 形式规约为模块名）。"""
    out: set[str] = set()
    try:
        tree = ast.parse(open(path, encoding="utf-8").read())
    except Exception:
        return out
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                out.add(a.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            if node.level == 0 and node.module:
                out.add(node.module.split(".")[0])
            elif node.level > 0:
                for a in node.names:
                    out.add(a.name)
    return out


def py_module_to_asset(module: str, idx_paths: set[str]) -> str | None:
    """模块名 → assets 内相对路径（按 basename 匹配 *.py；同名歧义 → None 不误报）。"""
    hits = {p for p in idx_paths if p.rsplit("/", 1)[-1] == module + ".py"}
    if len(hits) == 1:
        return next(iter(hits))
    return None


def asset_like_files(assets: str) -> list[str]:
    out = []
    for kind in ASSET_KINDS:
        root = os.path.join(assets, kind)
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d != "__pycache__"]
            for fn in filenames:
                if fn.endswith(".pyc"):
                    continue
                rel = os.path.relpath(os.path.join(dirpath, fn), assets).replace(os.sep, "/")
                out.append(rel)
    return sorted(out)


def exempt(rel: str) -> bool:
    return rel in EXEMPT_FILES or any(rel.startswith(p) for p in EXEMPT_PREFIXES)


def _check_consistency(ref: str, e: dict, assets: str, fails: list[str]) -> None:
    tf = e.get("truth_files") or []
    if not tf:
        fails.append(f"{ref}: truth_files 非空（组合成员清单）")
    if e.get("kind") not in WRAPPED_KINDS and not e.get("proj_rel"):
        fails.append(f"{ref}: proj_rel 必填（目录语义）")
    for rel in tf:
        if not os.path.exists(os.path.join(assets, rel)):
            fails.append(f"成员缺失：{ref} → {rel}")


def _sh_deps(abs_path: str, rel_dir: str, tf: set[str], assets: str, ref: str, rel: str, fails: list[str], warns: list[str]) -> None:
    try:
        text = open(abs_path, encoding="utf-8", errors="replace").read()
    except Exception:
        return
    for m in SH_SOURCE_RE.finditer(text):
        tok = m.group(1) or m.group(2) or m.group(3) or ""
        if tok.startswith(("$", "`", "(")) or "/" not in tok:
            continue
        resolved = sh_var_resolve(tok, rel_dir)
        if resolved is None or resolved in tf:
            continue
        if os.path.exists(os.path.join(assets, resolved)):
            fails.append(f"闭包缺口：{ref} → {rel} source {tok}（应为成员 {resolved}）")
        else:
            warns.append(f"source 路径不可解析（skip）：{ref} → {rel} :: {tok}")


def _check_closure(ref: str, e: dict, assets: str, idx_paths: set[str], fails: list[str], warns: list[str]) -> None:
    tf = set(e.get("truth_files") or [])
    for rel in tf:
        abs_path = os.path.join(assets, rel)
        if not os.path.exists(abs_path):
            continue
        rel_dir = os.path.dirname(rel)
        if rel.endswith(".py"):
            for mod in py_imports(abs_path):
                target = py_module_to_asset(mod, idx_paths)
                if target and target not in tf:
                    fails.append(f"闭包缺口：{ref} → {rel} import {mod}（应为成员 {target}）")
        elif rel.endswith(".sh"):
            _sh_deps(abs_path, rel_dir, tf, assets, ref, rel, fails, warns)


def run_checks(registry: dict, assets: str) -> tuple[list[str], list[str], list[str]]:
    entries = registry.get("entries", {})
    fails: list[str] = []
    warns: list[str] = []
    info: list[str] = []

    for ref, e in entries.items():
        _check_consistency(ref, e, assets, fails)

    declared = {rel for e in entries.values() for rel in (e.get("truth_files") or [])}
    # import 解析索引 = 全部 asset-like 文件（含未声明的——缺口检测的前提）
    idx_paths = set(asset_like_files(assets))

    for ref, e in entries.items():
        _check_closure(ref, e, assets, idx_paths, fails, warns)

    for rel in asset_like_files(assets):
        if rel in declared or exempt(rel):
            continue
        # 孤儿 = WARN 而非 FAIL：forge-registry 只声明"类 2 可调用"组合；其余文件由 store 侧
        # 采集器跟踪（两个 id 空间并存，migration.md「资产模型 v2」）。孤儿是新 ref 的收编候选（intake）。
        warns.append(f"孤儿（收编候选，intake）：{rel}（不被任何 forge ref 声明）")

    versioning_root = os.path.expanduser("~/.local/share/dev-forge/versioning")
    for ref in sorted(entries):
        tree_name = ref.replace(":", "_")
        has = os.path.isdir(os.path.join(versioning_root, tree_name + ".git"))
        info.append(f"版本树 {ref}: {'有' if has else '无（首次 sync-truth 建）'}")

    return fails, warns, info


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: registry_closure_check.py <forge-registry.json> <assets-dir>", file=sys.stderr)
        return 2
    registry = json.load(open(sys.argv[1]))
    assets = sys.argv[2]
    fails, warns, info = run_checks(registry, assets)
    for line in info:
        print(f"INFO: {line}")
    for line in warns:
        print(f"WARN: {line}")
    if fails:
        for line in fails:
            print(f"FAIL: {line}")
        print(f"RESULT: {len(fails)} fails")
        return 1
    print(f"RESULT: PASS（entries={len(registry.get('entries', {}))}, warnings={len(warns)}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
