// ADR-0008/0012 阶段 A 导出：把 first-party store 中已声明的平台对象资产
// 按 kindFileShape 包装成文件写入 assets 仓，并补 forge-registry.json entry。
// 序列化唯一实现是 @forge/collectors 的 wrappedFiles；本模块只负责选材、落点与幂等。
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { kindFileShape, refsOfAsset, wrappedFiles } from '@forge/collectors';
import type { Asset } from '@forge/schema';

export interface WrappedExportReport {
  written: string[];
  unchanged: string[];
  entriesAdded: string[];
  entriesSkipped: string[];
  conflicts: string[];
}

export interface ExportWrappedOpts {
  storeDir: string;
  assetsRoot: string;
  registryPath: string;
  dryRun?: boolean;
}

/** kind → 包装目录（相对 assetsRoot） */
const KIND_DIRS: Record<string, string> = {
  agent: 'agents',
  skill: 'skills',
  'autopilot-registration': 'registrations',
  'mcp-endpoint': 'endpoints',
};

/**
 * ADR-0012 类2 边界（按生产形态归类）：包装只收「平台对象形态」的资产；
 * 文件形态来源（CC 自有文件域 claude-global / claude-projects）的产物属类 1 文件组合，
 * 不得重复包装成类 2 真源（如 CC 侧 skill 仅 multica 副本才是类 2）。
 * 单一判定点：新增双形态 kind 在此扩展。
 * mcp-endpoint 的 claude-file 脱敏视图按 ADR-0012 决策 2/3 仍属类 2（例外白名单）。
 */
const FILE_FORM_COLLECTORS: ReadonlySet<string> = new Set(['claude-global', 'claude-projects']);
const CLASS2_FILE_FORM_KINDS: ReadonlySet<string> = new Set(['mcp-endpoint']);

interface WrappedTarget {
  /** posix 风格相对 assetsRoot 的路径 */
  relPath: string;
  content: string;
}

function isExportable(asset: Asset): boolean {
  const registry = (asset.payload as { registry?: { declared?: boolean } }).registry;
  if (registry?.declared !== true) return false;
  if (kindFileShape(asset.kind) === null) return false;
  // 池子 endpoint 只观测不可真源（ADR-0012 决策 3/5）
  if ((asset.payload as { scope?: unknown }).scope === 'pool') return false;
  // 文件形态来源（CC 文件域）不包装成类 2 真源（ADR-0012）
  if (FILE_FORM_COLLECTORS.has(asset.source.collector) && !CLASS2_FILE_FORM_KINDS.has(asset.kind)) return false;
  const prefix = `${asset.kind}:`;
  if (!asset.id.startsWith(prefix)) return false;
  if (!KIND_DIRS[asset.kind]) return false;
  return asset.id.length > prefix.length;
}

async function loadExportableAssets(storeDir: string): Promise<Asset[]> {
  let entries;
  try {
    entries = await readdir(storeDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.includes('.forge-bak'))
    .map((e) => e.name)
    .sort();
  const assets: Asset[] = [];
  for (const file of files) {
    const rec = JSON.parse(await readFile(join(storeDir, file), 'utf8')) as { asset?: Asset };
    if (rec?.asset && typeof rec.asset.id === 'string' && isExportable(rec.asset)) assets.push(rec.asset);
  }
  return assets;
}

function wrappedTargets(asset: Asset): WrappedTarget[] {
  const name = asset.id.slice(asset.kind.length + 1);
  const dir = KIND_DIRS[asset.kind];
  return wrappedFiles(asset).map((f) => ({ relPath: `${dir}/${name}/${f.treePath}`, content: f.content }));
}

async function writeTarget(
  assetsRoot: string,
  target: WrappedTarget,
  dryRun: boolean,
  report: WrappedExportReport
): Promise<void> {
  const full = join(assetsRoot, ...target.relPath.split('/'));
  const existing = existsSync(full) ? await readFile(full, 'utf8') : null;
  if (existing === target.content) {
    report.unchanged.push(target.relPath);
    return;
  }
  report.written.push(target.relPath);
  if (dryRun) return;
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, target.content);
}

function buildEntry(asset: Asset, targets: WrappedTarget[]): Record<string, unknown> {
  const refs = [...new Set(refsOfAsset(asset).map((r) => r.ref))].sort();
  return {
    kind: asset.kind,
    name: asset.name,
    truth_files: targets.map((t) => t.relPath),
    ...(asset.platforms && asset.platforms.length > 0 ? { platforms: asset.platforms } : {}),
    ...(refs.length > 0 ? { refs } : {}),
  };
}

interface RegistryFile {
  entries: Record<string, unknown>;
  [key: string]: unknown;
}

async function loadRegistry(registryPath: string): Promise<RegistryFile> {
  if (!existsSync(registryPath)) return { entries: {} };
  const raw = JSON.parse(await readFile(registryPath, 'utf8')) as Partial<RegistryFile>;
  return { ...raw, entries: raw.entries ?? {} };
}

type EntryStatus = 'missing' | 'same' | 'conflict';

function entryStatus(registry: RegistryFile, asset: Asset, entry: Record<string, unknown>): EntryStatus {
  const existing = registry.entries[asset.id];
  if (existing === undefined) return 'missing';
  return isDeepStrictEqual(existing, entry) ? 'same' : 'conflict';
}

/** 导出已声明的包装型资产：写包装文件 + 补 registry entry（幂等；dryRun 零写入） */
export async function exportWrapped(opts: ExportWrappedOpts): Promise<WrappedExportReport> {
  const dryRun = opts.dryRun === true;
  const report: WrappedExportReport = {
    written: [],
    unchanged: [],
    entriesAdded: [],
    entriesSkipped: [],
    conflicts: [],
  };
  const assets = await loadExportableAssets(opts.storeDir);
  let registry = await loadRegistry(opts.registryPath);

  for (const asset of assets) {
    const targets = wrappedTargets(asset);
    const entry = buildEntry(asset, targets);
    const status = entryStatus(registry, asset, entry);
    if (status === 'conflict') {
      // 冲突资产不写任何文件、不加 entry，只记 conflicts 供人工裁决
      report.conflicts.push(asset.id);
      continue;
    }
    if (status === 'missing') {
      report.entriesAdded.push(asset.id);
      registry = { ...registry, entries: { ...registry.entries, [asset.id]: entry } };
    } else {
      report.entriesSkipped.push(asset.id);
    }
    for (const target of targets) await writeTarget(opts.assetsRoot, target, dryRun, report);
  }

  if (report.entriesAdded.length > 0 && !dryRun) {
    await writeFile(opts.registryPath, JSON.stringify(registry, null, 2) + '\n');
  }
  return report;
}
