#!/usr/bin/env python3
"""grepai hybrid search sidecar: Dense (grepai) + local BM25 (SQLite FTS5) + RRF.

WHY a sidecar instead of grepai's built-in hybrid: grepai's text channel is only
lowercase token + substring matching (not true BM25), and `grepai search
--workspace` IGNORES hybrid entirely. This repo runs in workspace mode, so the
dense and lexical channels must be fused outside grepai.

The BM25 corpus is read straight from grepai's `chunks` table (same Postgres that
grepai writes), so the lexical index never drifts from the dense index. It is a
pure on-demand CLI -- no resident service. SQLite FTS5 `trigram` tokenizer makes
Chinese substring matching work without a word segmenter. Terms shorter than a
trigram (e.g. 2-char Chinese like 击杀/超时) fall back to an ILIKE substring channel
over the same corpus. `hybrid_mcp.py` wraps `run_search()` as an MCP tool.

Requires one of: psycopg2 (present on the 105 workstation) or the `psql` binary.

Examples:
  hybrid_search.py index                       # full rebuild from chunks
  hybrid_search.py sync                        # incremental reconcile
  hybrid_search.py search "宿主等待上限 击杀" --project godot-qa-toolkit --limit 10
  hybrid_search.py search "timeout_pinned" --dense-only   # baseline for HYBRID-02
  hybrid_search.py stats
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from typing import Any

DEFAULT_WORKSPACE = "Seed"
DEFAULT_RRF_K = 60
DEFAULT_DENSE_TIMEOUT = 30  # seconds; default cap for the grepai dense leg


# --------------------------------------------------------------------------- #
# Corpus access (Postgres `chunks`)
# --------------------------------------------------------------------------- #
def load_dsn(args: argparse.Namespace) -> str:
    if args.dsn:
        return args.dsn
    ws_yaml = os.path.expanduser(args.workspace_yaml)
    try:
        text = open(ws_yaml, encoding="utf-8").read()
    except OSError as exc:
        sys.exit(f"error: cannot read {ws_yaml}: {exc} (pass --dsn)")
    match = re.search(r"\bdsn:\s*(\S+)", text)
    if not match:
        sys.exit(f"error: no `dsn:` under store in {ws_yaml} (pass --dsn)")
    return match.group(1)


def _dsn_from_workspace_yaml(path: str = "~/.grepai/workspace.yaml") -> str | None:
    try:
        text = open(os.path.expanduser(path), encoding="utf-8").read()
    except OSError:
        return None
    match = re.search(r"\bdsn:\s*(\S+)", text)
    return match.group(1) if match else None


def _split(dsn: str) -> dict[str, str]:
    # postgres://user:pass@host:port/db?...
    m = re.match(r"postgres(?:ql)?://(?P<user>[^:@/]+)(?::(?P<pw>[^@/]*))?@"
                 r"(?P<host>[^:/]+)(?::(?P<port>\d+))?/(?P<db>[^?]+)", dsn)
    if not m:
        raise ValueError(f"unsupported dsn: {dsn}")
    return m.groupdict()


def fetch_chunks(dsn: str, project: str | None, path: str | None) -> list[tuple]:
    """Return (id, file_path, start_line, end_line, content) rows from chunks."""
    where, params = [], []
    if project:
        where.append("split_part(file_path,'/',2) = %s")
        params.append(project)
    if path:
        where.append("file_path LIKE %s")
        params.append(f"%{path}%")
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    sql = ("SELECT id, file_path, start_line, end_line, content FROM chunks"
           + clause + " ORDER BY file_path, start_line")

    try:
        import psycopg2  # type: ignore
    except ImportError:
        return _fetch_via_psql(dsn, sql, params, project, path)

    with psycopg2.connect(dsn) as conn, conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def _fetch_via_psql(dsn: str, sql: str, params: list, project, path) -> list[tuple]:
    """Fallback when psycopg2 is absent (e.g. on the Mac): psql COPY ... CSV."""
    if not shutil.which("psql"):
        sys.exit("error: neither psycopg2 nor psql is available")
    # psql -v params are awkward; inline safely-quoted literals instead.
    def lit(v):
        return "'" + str(v).replace("'", "''") + "'"
    where_sql = sql
    if params:
        # rebuild clause with literals (params came from our own controlled filters)
        i = iter(params)
        where_sql = sql
        for p in params:
            where_sql = where_sql.replace("%s", lit(next(i)), 1)
    copy = f"COPY ({where_sql}) TO STDOUT WITH (FORMAT csv)"
    proc = subprocess.run(["psql", dsn, "-v", "ON_ERROR_STOP=1", "-c", copy],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        sys.exit(f"error: psql failed: {proc.stderr.strip()}")
    rows = []
    for rec in csv.reader(proc.stdout.splitlines()):
        if len(rec) < 5:
            continue
        rows.append((rec[0], rec[1], int(rec[2]), int(rec[3]), rec[4]))
    return rows


# --------------------------------------------------------------------------- #
# SQLite FTS5 index
# --------------------------------------------------------------------------- #
def _open_db(dbpath: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(dbpath), exist_ok=True)
    conn = sqlite3.connect(dbpath)
    conn.execute(
        "CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5("
        "chunk_key UNINDEXED, file_path UNINDEXED, start_line UNINDEXED, "
        "end_line UNINDEXED, project UNINDEXED, content, tokenize='trigram')")
    conn.execute("CREATE TABLE IF NOT EXISTS chunk_meta("
                 "chunk_key TEXT PRIMARY KEY, sha TEXT NOT NULL)")
    return conn


def _project_of(file_path: str) -> str:
    parts = file_path.split("/")
    return parts[1] if len(parts) > 1 else ""


def cmd_index(args: argparse.Namespace) -> int:
    dsn = load_dsn(args)
    rows = fetch_chunks(dsn, None, None)
    conn = _open_db(args.db)
    with conn:
        conn.execute("DELETE FROM chunks_fts")
        conn.execute("DELETE FROM chunk_meta")
        conn.executemany(
            "INSERT INTO chunks_fts(chunk_key,file_path,start_line,end_line,project,content)"
            " VALUES (?,?,?,?,?,?)",
            [(r[0], r[1], r[2], r[3], _project_of(r[1]), r[4]) for r in rows])
        conn.executemany(
            "INSERT OR REPLACE INTO chunk_meta(chunk_key,sha) VALUES (?,?)",
            [(r[0], _sha(r[4])) for r in rows])
    print(f"index: {len(rows)} chunks -> {args.db}")
    return 0


def _sha(text: str) -> str:
    return hashlib.sha1((text or "").encode("utf-8", "replace")).hexdigest()


def cmd_sync(args: argparse.Namespace) -> int:
    dsn = load_dsn(args)
    rows = fetch_chunks(dsn, None, None)
    conn = _open_db(args.db)
    local = dict(conn.execute("SELECT chunk_key, sha FROM chunk_meta").fetchall())
    current = {r[0]: _sha(r[4]) for r in rows}
    added = updated = removed = 0
    with conn:
        for r in rows:
            key = r[0]
            if key not in local:
                added += 1
            elif local[key] != current[key]:
                updated += 1
                conn.execute("DELETE FROM chunks_fts WHERE chunk_key=?", (key,))
            else:
                continue
            conn.execute(
                "INSERT INTO chunks_fts(chunk_key,file_path,start_line,end_line,project,content)"
                " VALUES (?,?,?,?,?,?)",
                (key, r[1], r[2], r[3], _project_of(r[1]), r[4]))
            conn.execute("INSERT OR REPLACE INTO chunk_meta(chunk_key,sha) VALUES (?,?)",
                         (key, current[key]))
        for key in list(local):
            if key not in current:
                removed += 1
                conn.execute("DELETE FROM chunks_fts WHERE chunk_key=?", (key,))
                conn.execute("DELETE FROM chunk_meta WHERE chunk_key=?", (key,))
    print(f"sync: +{added} ~{updated} -{removed} (total {len(current)})")
    return 0


def cmd_stats(args: argparse.Namespace) -> int:
    dsn = load_dsn(args)
    total = len(fetch_chunks(dsn, None, None))
    conn = _open_db(args.db)
    local = conn.execute("SELECT count(*) FROM chunks_fts").fetchone()[0]
    print(json.dumps({"chunks_source": total, "fts_indexed": local,
                      "in_sync": total == local}, indent=2))
    return 0


# --------------------------------------------------------------------------- #
# Search: dense + BM25 + RRF
# --------------------------------------------------------------------------- #
def _terms(query: str) -> list[str]:
    return [t for t in re.split(r"\s+", query.strip()) if t]


def _fts_query(terms: list[str]) -> str:
    # FTS5 trigram indexes 3+ char tokens; shorter terms (e.g. 2-char CJK like
    # 击杀/超时) cannot match here and are handled by the LIKE channel below.
    long = [t for t in terms if len(t) >= 3]
    if not long:
        return ""
    # Each term as a quoted phrase (trigram => CJK substring); OR for recall,
    # bm25() still ranks the pool. Phrase-quoting neutralises FTS5 operators.
    return " OR ".join('"' + t.replace('"', '""') + '"' for t in long)


def _fts_candidates(dbpath, terms, projects, path, limit) -> list[dict]:
    match = _fts_query(terms)
    if not match:
        return []
    conn = _open_db(dbpath)
    sql = ("SELECT chunk_key,file_path,start_line,end_line,project,"
           "bm25(chunks_fts) AS s FROM chunks_fts WHERE chunks_fts MATCH ?")
    sql += " ORDER BY s ASC"
    rows = conn.execute(sql, [match]).fetchall()
    # FTS5 does not honour LIKE / efficient IN on its (virtual) columns, so the
    # project(s) and path filters are applied in Python over the bm25-ordered set.
    pset = set(projects) if projects else None
    if pset:
        rows = [r for r in rows if r[4] in pset]
    if path:
        rows = [r for r in rows if path in r[1]]
    return [{"file_path": r[1], "start_line": r[2], "end_line": r[3],
             "project": r[4], "s": r[5], "src": "fts"} for r in rows[:limit]]


def _run_pg_query(dsn: str, sql: str, params: list) -> list[tuple]:
    try:
        import psycopg2  # type: ignore
        with psycopg2.connect(dsn) as conn, conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.fetchall()
    except ImportError:
        return _run_pg_query_psql(dsn, sql, params)


def _run_pg_query_psql(dsn: str, sql: str, params: list) -> list[tuple]:
    if not shutil.which("psql"):
        return []
    s = sql
    for p in params:
        lit = "'" + str(p).replace("'", "''") + "'"
        s = s.replace("%s", lit, 1)
    proc = subprocess.run(["psql", dsn, "-v", "ON_ERROR_STOP=1", "-c",
                           f"COPY ({s}) TO STDOUT WITH (FORMAT csv)"],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        return []
    out = []
    for rec in csv.reader(proc.stdout.splitlines()):
        if len(rec) < 4:
            continue
        out.append((rec[0], int(rec[1]), int(rec[2]), rec[3]))
    return out


def _pg_like_candidates(dsn, terms, projects, path, limit) -> list[dict]:
    """Substring fallback for terms shorter than a trigram (e.g. 2-char CJK).

    FTS5 trigram cannot index tokens under 3 chars, so those terms are matched by
    a case-insensitive `position()` substring scan over the same `chunks` corpus
    (no LIKE wildcards, so a `%`/`_` in a term matches literally) and merged into
    the BM25 leg. Ranked by how many of the short terms a chunk contains, then path.
    """
    short = [t for t in terms if 0 < len(t) < 3]
    if not short or not dsn:
        return []
    found = ["position(lower(%s) in lower(content)) > 0"] * len(short)
    score = " + ".join(["(CASE WHEN position(lower(%s) in lower(content)) > 0 "
                        "THEN 1 ELSE 0 END)"] * len(short))
    where = ["(" + " OR ".join(found) + ")"]
    where_params = list(short)  # raw terms; no wildcard wrapping
    if projects:
        where.append("split_part(file_path,'/',2) IN ("
                     + ",".join(["%s"] * len(projects)) + ")")
        where_params += list(projects)
    if path:
        where.append("file_path LIKE %s")
        where_params.append("%" + path + "%")
    sql = (f"SELECT file_path,start_line,end_line,{score} AS score FROM chunks "
           f"WHERE {' AND '.join(where)} ORDER BY score DESC, file_path LIMIT %s")
    params = list(short) + where_params + [limit]
    rows = _run_pg_query(dsn, sql, params)
    return [{"file_path": r[0], "start_line": r[1], "end_line": r[2],
             "project": _project_of(r[0]), "s": None, "src": "like"} for r in rows]


def bm25_candidates(dbpath, dsn, query, projects, path, limit) -> list[dict]:
    terms = _terms(query)
    if not terms:
        return []
    cands = _fts_candidates(dbpath, terms, projects, path, limit)
    cands += _pg_like_candidates(dsn, terms, projects, path, limit)
    seen, out = set(), []
    for c in cands:
        key = _key_of(c)
        if key in seen:
            continue
        seen.add(key)
        out.append(c)
    return out[:limit]


def dense_search(grepai: str, query, workspace, projects, path, limit,
                 timeout=None) -> tuple[list[dict], bool]:
    """Run grepai dense search. Returns (results, timed_out)."""
    cmd = [grepai, "search", query, "--workspace", workspace, "--json",
           "--limit", str(limit)]
    for p in projects:
        cmd += ["--project", p]
    if path:
        cmd += ["--path", path]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        sys.stderr.write(f"warn: grepai dense timed out after {timeout}s\n")
        return [], True
    if proc.returncode != 0:
        sys.stderr.write(f"warn: grepai dense failed rc={proc.returncode}: "
                         f"{proc.stderr.strip()}\n")
        return [], False
    try:
        data = json.loads(proc.stdout or "[]")
    except json.JSONDecodeError:
        sys.stderr.write("warn: grepai dense returned non-JSON\n")
        return [], False
    return (data if isinstance(data, list) else data.get("results", [])), False


def _key_of(r: dict) -> tuple:
    return (r.get("file_path"), r.get("start_line"), r.get("end_line"))


def fuse(dense: list[dict], bm25: list[dict], k: int) -> list[dict]:
    agg: dict[tuple, dict] = {}

    def add(rec, source, rank, raw_score):
        key = _key_of(rec)
        e = agg.setdefault(key, {
            "file_path": rec.get("file_path"), "start_line": rec.get("start_line"),
            "end_line": rec.get("end_line"), "rrf_score": 0.0,
            "dense_rank": None, "dense_score": None,
            "bm25_rank": None, "bm25_score": None})
        e["rrf_score"] += 1.0 / (k + rank)
        e[f"{source}_rank"] = rank
        e[f"{source}_score"] = raw_score

    for i, r in enumerate(dense, 1):
        add(r, "dense", i, r.get("score"))
    for i, r in enumerate(bm25, 1):
        add(r, "bm25", i, r.get("s"))
    return sorted(agg.values(), key=lambda e: e["rrf_score"], reverse=True)


def run_search(query, projects=None, path=None, limit=10, rrf_k=DEFAULT_RRF_K,
               dense_only=False, dsn=None, db=None, workspace=DEFAULT_WORKSPACE,
               grepai_bin=None, dense_timeout=DEFAULT_DENSE_TIMEOUT) -> list[dict]:
    """Programmatic entry shared by the CLI and the MCP server."""
    projects = projects or []
    if dense_timeout is None:
        dense_timeout = DEFAULT_DENSE_TIMEOUT
    grepai_bin = grepai_bin or (shutil.which("grepai") or "grepai")
    db = db or os.path.expanduser("~/.cache/grepai-hybrid/seed_fts.sqlite")
    if dsn is None:
        dsn = _dsn_from_workspace_yaml()
    dense, dense_timed_out = dense_search(grepai_bin, query, workspace, projects,
                                          path, limit, dense_timeout)
    if dense_only:
        return [{"rank": i, **_pick(r), "dense_timed_out": dense_timed_out}
                for i, r in enumerate(dense, 1)]
    bm25 = bm25_candidates(db, dsn, query, projects, path, limit)
    out = fuse(dense, bm25, rrf_k)[:limit]
    for r in out:
        r["dense_timed_out"] = dense_timed_out
    return out


def cmd_search(args: argparse.Namespace) -> int:
    out = run_search(args.query, projects=args.project, path=args.path,
                     limit=args.limit, rrf_k=args.rrf_k, dense_only=args.dense_only,
                     dsn=args.dsn, db=args.db, workspace=args.workspace,
                     grepai_bin=args.grepai_bin, dense_timeout=args.dense_timeout)
    _emit(args, out)
    return 0


def _pick(r: dict) -> dict:
    return {"file_path": r.get("file_path"), "start_line": r.get("start_line"),
            "end_line": r.get("end_line"), "score": r.get("score")}


def _emit(args: argparse.Namespace, rows: list[dict]) -> None:
    if args.emit == "json":
        print(json.dumps(rows, indent=2, ensure_ascii=False))
        return
    for i, r in enumerate(rows, 1):
        src = []
        if r.get("dense_rank"):
            src.append(f"dense#{r['dense_rank']}")
        if r.get("bm25_rank"):
            src.append(f"bm25#{r['bm25_rank']}")
        score = r.get("rrf_score", r.get("score"))
        print(f"{i:>2}  {score!s:<12} {r['file_path']}:{r['start_line']}-{r['end_line']}"
              f"  [{' '.join(src) or 'dense'}]")


# --------------------------------------------------------------------------- #
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--db", default=os.path.expanduser(
        "~/.cache/grepai-hybrid/seed_fts.sqlite"), help="SQLite FTS index path")
    p.add_argument("--dsn", default=None, help="Postgres DSN (default: from workspace.yaml)")
    p.add_argument("--workspace-yaml", default="~/.grepai/workspace.yaml")
    p.add_argument("--workspace", default=DEFAULT_WORKSPACE)
    p.add_argument("--grepai-bin", default=shutil.which("grepai") or "grepai")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("index", help="full rebuild of the BM25 index from chunks")
    sub.add_parser("sync", help="incremental reconcile with chunks")
    sub.add_parser("stats", help="index vs chunks coverage")

    s = sub.add_parser("search", help="dense + BM25 + RRF fused search")
    s.add_argument("query")
    s.add_argument("--project", action="append", default=[])
    s.add_argument("--path", default=None)
    s.add_argument("--limit", type=int, default=10)
    s.add_argument("--rrf-k", type=int, default=DEFAULT_RRF_K)
    s.add_argument("--dense-only", action="store_true", help="dense baseline (no fusion)")
    s.add_argument("--dense-timeout", type=float, default=DEFAULT_DENSE_TIMEOUT,
                   help=f"dense leg subprocess timeout in seconds (default {DEFAULT_DENSE_TIMEOUT})")
    s.add_argument("--emit", choices=["json", "table"], default="json")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return {"index": cmd_index, "sync": cmd_sync, "stats": cmd_stats,
            "search": cmd_search}[args.cmd](args)


if __name__ == "__main__":
    raise SystemExit(main())
