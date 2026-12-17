// forge 统一取用接口的 HTTP 面（Phase 4，Owner 2026-12-17 定案）：
// GET /api/forge/assets/:ref            → 内容模式信封（投影路径 + 真源指纹 + stale）
// GET /api/forge/assets/:ref/history    → 投影线提交历史
// POST /api/forge/assets/:ref/sync      → 真源 → 投影区（重物化；body 需 confirm:true）
// POST /api/forge/assets/:ref/adopt     → 以投影为准采纳进真源（body 需 confirm:true）
// ref 解析/投影路径/指纹计算与 bin/forge 同源：读 forge-registry.json + assets/ 真源 +
// ~/.local/share/dev-forge/projections/ 投影区。历史读 projection-git bare 库。
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export interface ForgeRefEntry {
  kind?: string;
  name?: string;
  truth_files?: string[];
  proj_rel?: string;
  strip_prefix?: string;
  run?: string;
}
export interface ForgeRegistry {
  entries?: Record<string, ForgeRefEntry>;
}

export interface ForgeDeps {
  devforgeRoot: string;
  home: string;
}

function fileSha(path: string): string | null {
  if (!existsSync(path) || !statSync(path).isFile()) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function peelRel(entry: ForgeRefEntry, rel: string): string {
  const strip = entry.strip_prefix ?? '';
  if (strip && rel.startsWith(strip)) return rel.slice(strip.length);
  return rel.split('/').pop() ?? rel;
}

export function loadRegistry(deps: ForgeDeps): ForgeRegistry {
  try {
    return JSON.parse(readFileSync(join(deps.devforgeRoot, 'forge-registry.json'), 'utf8')) as ForgeRegistry;
  } catch {
    return { entries: {} };
  }
}

export function resolveForgeRef(ref: string, deps: ForgeDeps, reg: ForgeRegistry) {
  const entry = reg.entries?.[ref];
  if (!entry || !entry.proj_rel || !entry.truth_files?.length) return null;
  const projRoot = join(deps.home, '.local', 'share', 'dev-forge', 'projections');
  return {
    entry,
    projDir: join(projRoot, entry.proj_rel),
    truthPaths: entry.truth_files.map((rel) => ({ abs: join(deps.devforgeRoot, 'assets', rel), rel })),
  };
}

function gitDirFor(ref: string, deps: ForgeDeps): string {
  return join(deps.home, '.local', 'share', 'dev-forge', 'projection-git', `${ref.replaceAll(':', '--')}.git`);
}

export function forgeEnvelope(
  ref: string,
  resolved: NonNullable<ReturnType<typeof resolveForgeRef>>
): Record<string, unknown> {
  const truthSha: Record<string, string | null> = {};
  const projSha: Record<string, string | null> = {};
  let drifted = false;
  for (const { abs, rel } of resolved.truthPaths) {
    const t = fileSha(abs);
    const p = fileSha(join(resolved.projDir, peelRel(resolved.entry, rel)));
    truthSha[rel] = t;
    projSha[rel] = p;
    if (t && p && t !== p) drifted = true;
    if (t === null || p === null) drifted = true;
  }
  return {
    ref,
    kind: resolved.entry.kind ?? 'unknown',
    name: resolved.entry.name ?? null,
    projection: resolved.projDir,
    truth_sha256: truthSha,
    projection_sha256: projSha,
    stale: drifted,
  };
}

export function forgeHistory(ref: string, deps: ForgeDeps, limit = 30): Array<{ hash: string; subject: string; date: string }> {
  const gdir = gitDirFor(ref, deps);
  if (!existsSync(gdir)) return [];
  try {
    const out = execFileSync(
      'git',
      ['-C', gdir, 'log', `--pretty=format:%H%x1f%cs%x1f%s`, `-n`, String(limit)],
      { encoding: 'utf8' }
    );
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, date, subject] = line.split('\x1f');
        return { hash, date, subject };
      });
  } catch {
    return [];
  }
}

export function forgeHistoryContent(ref: string, hash: string, deps: ForgeDeps): string | null {
  const resolved = resolveForgeRef(ref, deps, loadRegistry(deps));
  if (!resolved) return null;
  const gdir = gitDirFor(ref, deps);
  if (!existsSync(gdir)) return null;
  const rel = resolved.entry.truth_files![0];
  const peeled = peelRel(resolved.entry, rel);
  try {
    return execFileSync('git', ['-C', gdir, 'show', `${hash}:${peeled}`], { encoding: 'utf8' });
  } catch {
    return null;
  }
}

/** sync：真源 → 投影区（重物化）。返回写了的文件数；真源缺失文件报错。 */
export function forgeSync(ref: string, deps: ForgeDeps): { ok: boolean; written: number; error?: string } {
  const resolved = resolveForgeRef(ref, deps, loadRegistry(deps));
  if (!resolved) return { ok: false, written: 0, error: `unknown ref: ${ref}` };
  const { mkdirSync, copyFileSync } = require('node:fs') as typeof import('node:fs');
  let written = 0;
  try {
    mkdirSync(resolved.projDir, { recursive: true });
    for (const { abs, rel } of resolved.truthPaths) {
      if (!existsSync(abs)) return { ok: false, written, error: `truth file missing: ${abs}` };
      const dst = join(resolved.projDir, peelRel(resolved.entry, rel));
      mkdirSync(dst.slice(0, dst.lastIndexOf('/')), { recursive: true });
      copyFileSync(abs, dst);
      written++;
    }
  } catch (e) {
    return { ok: false, written, error: String(e) };
  }
  return { ok: true, written };
}
