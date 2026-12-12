#!/usr/bin/env python3
"""Minimal stdio MCP server exposing `hybrid_search` (Dense + BM25 + RRF).

WHY: agent sessions call MCP tools, not the CLI. This wraps `hybrid_search.py`'s
programmatic `run_search()` as an MCP tool so an agent can request the fused
(Dense+BM25+RRF) results directly, alongside the existing `grepai_search`.

Registered in `~/.claude.json` `mcpServers` as a stdio server; agent runtimes read
that at session start and expose it as `mcp__hybrid__hybrid_search`.

Pure standard library (JSON-RPC 2.0 over newline-delimited stdio); no MCP SDK
required. Each tools/call shells into the same code path as the CLI, so dense
(grepai) + local BM25 stay in lockstep.
"""

from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hybrid_search as hs  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"

TOOLS = [
    {
        "name": "hybrid_search",
        "description": (
            "Dense (grepai/qwen3) + local BM25 (SQLite FTS5, with 2-char Chinese "
            "substring fallback) + RRF fused code search over the grepai Seed "
            "workspace. Returns chunks with dense_rank / bm25_rank / rrf_score."),
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "natural-language or keyword query"},
                "projects": {
                    "type": ["string", "array"],
                    "items": {"type": "string"},
                    "description": "project name(s), e.g. godot-qa-toolkit (repeatable)",
                },
                "path": {"type": "string", "description": "file path prefix filter"},
                "limit": {"type": "integer", "default": 10},
                "rrf_k": {"type": "integer", "default": 60},
                "dense_only": {"type": "boolean", "default": False},
                "dense_timeout": {"type": "number", "default": hs.DEFAULT_DENSE_TIMEOUT,
                                  "description": "dense leg timeout (s); dense results marked via dense_timed_out"},
            },
            "required": ["query"],
        },
    }
]


def _run(args: dict) -> list[dict]:
    projects = args.get("projects") or []
    if isinstance(projects, str):
        projects = [projects]
    return hs.run_search(
        args["query"],
        projects=projects,
        path=args.get("path"),
        limit=int(args.get("limit", 10)),
        rrf_k=int(args.get("rrf_k", 60)),
        dense_only=bool(args.get("dense_only", False)),
        dense_timeout=args.get("dense_timeout"),
    )


def handle(req: dict) -> dict | None:
    method = req.get("method")
    rid = req.get("id")
    if method == "initialize":
        return {"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "hybrid-search", "version": "1.0.0"}}}
    if rid is None:  # notification (e.g. notifications/initialized) — no reply
        return None
    if method == "ping":
        return {"jsonrpc": "2.0", "id": rid, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}}
    if method == "tools/call":
        params = req.get("params") or {}
        name = params.get("name")
        if name != "hybrid_search":
            return {"jsonrpc": "2.0", "id": rid,
                    "error": {"code": -32601, "message": f"unknown tool {name!r}"}}
        try:
            result = _run(params.get("arguments") or {})
            return {"jsonrpc": "2.0", "id": rid, "result": {
                "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}],
                "isError": False}}
        except Exception as exc:  # noqa: BLE001 — surface to the client, never crash the loop
            return {"jsonrpc": "2.0", "id": rid, "result": {
                "content": [{"type": "text", "text": f"error: {type(exc).__name__}: {exc}"}],
                "isError": True}}
    return {"jsonrpc": "2.0", "id": rid,
            "error": {"code": -32601, "message": f"unknown method {method!r}"}}


def main() -> int:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        resp = handle(req)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
