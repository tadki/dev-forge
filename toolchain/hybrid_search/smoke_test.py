#!/usr/bin/env python3
"""Standalone smoke test for hybrid_search/hybrid_mcp (no DB or Ollama needed).

Covers: 2-char vs 3-char BM25 term split, LIKE terms are not wrapped in wildcards,
dense timeout default, and the MCP handshake (initialize + tools/list). Run:
    python3 toolchain/hybrid_search/smoke_test.py
Exit 0 = pass.
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import hybrid_search as hs  # noqa: E402

failures = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        failures.append(name)


# --- term split: 2-char goes to the LIKE channel, 3-char to FTS5 ---
check("_terms splits on whitespace", hs._terms("击杀 超时 宿主等待") == ["击杀", "超时", "宿主等待"])
check("_fts_query keeps only >=3-char terms",
      hs._fts_query(["击杀", "宿主等待"]) == '"宿主等待"')
check("_fts_query empty when only short terms", hs._fts_query(["击杀", "超时"]) == "")
check("default dense timeout is a finite cap", hs.DEFAULT_DENSE_TIMEOUT > 0)

# --- L-b: 2-char terms must NOT be wildcard-wrapped (no bare LIKE %term%) ---
src = open(os.path.join(HERE, "hybrid_search.py"), encoding="utf-8").read()
check("like channel uses position() (no LIKE wildcard on the term)",
      "position(lower(%s) in lower(content)) > 0" in src and '"%" + t + "%"' not in src)

# --- L-c: dense timeout default applied when caller passes None ---
check("run_search signature defaults dense_timeout",
      "dense_timeout=DEFAULT_DENSE_TIMEOUT" in src)

# --- MCP handshake (no DB needed) ---
proc = subprocess.Popen([sys.executable, os.path.join(HERE, "hybrid_mcp.py")],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)


def rpc(obj):
    proc.stdin.write(json.dumps(obj) + "\n")
    proc.stdin.flush()
    return json.loads(proc.stdout.readline())


init = rpc({"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2024-11-05", "capabilities": {},
                       "clientInfo": {"name": "smoke", "version": "0"}}})
check("MCP initialize returns serverInfo",
      init.get("result", {}).get("serverInfo", {}).get("name") == "hybrid-search")
proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
proc.stdin.flush()
tl = rpc({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
names = [t["name"] for t in tl.get("result", {}).get("tools", [])]
check("MCP tools/list exposes hybrid_search", names == ["hybrid_search"])
proc.terminate()

print(f"\n{'ALL PASS' if not failures else 'FAILURES: ' + ', '.join(failures)}")
sys.exit(0 if not failures else 1)
