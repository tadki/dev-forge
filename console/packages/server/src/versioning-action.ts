// 资产版本树服务端动作层（Owner 2026-12-18 语义）：把 @forge/versioning 的核心与
// forge-registry.json / assets 仓 / 投影区目录接起来。
// 端点：GET /api/versioning/assets（列表）/ GET /api/versioning/assets/:assetId（总览+历史+diff）/
//       POST :assetId/sync-truth | materialize | capture | replay | adopt-truth | delete-pointer（均 confirm 门）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { AssetTree, captureExternalChanges, materialize, removeWorktree, worktreePathFor, TRUTH_BRANCH, PROJECTION_PREFIX, type VersioningDeps } from '@forge/versioning';

export interface RegistryEntryV {
  kind?: string;
  name?: string;
  truth_files?: string[];
  proj_rel?: string;
  strip_prefix?: string;
  platforms?: string[];
  primary_platform?: string;
}

export interface VersioningEnv {
  devforgeRoot: string;
  home: string;
  versioningDeps: VersioningDeps;
}

export interface VersioningEndpointsDeps {
  env: () => VersioningEnv;
}

export function loadForgeRegistry(devforgeRoot: string): Record<string, RegistryEntryV> {
  try {
    const raw = JSON.parse(readFileSync(join(devforgeRoot, 'forge-registry.json'), 'utf8')) as { entries?: Record<string, RegistryEntryV> };
    return raw.entries ?? {};
  } catch {
    return {};
  }
}

function peelRel(entry: RegistryEntryV, rel: string): string {
  const strip = entry.strip_prefix ?? '';
  if (strip && rel.startsWith(strip)) return rel.slice(strip.length);
  return rel.split('/').pop() ?? rel;
}

/** 资产声明的平台（指针数 = 声明平台数，Owner 语义）；缺省 platforms → 无指针（truth only） */
export function declaredPlatforms(entry: RegistryEntryV): string[] {
  return entry.platforms ?? [];
}

function primaryPlatformOf(entry: RegistryEntryV): string | undefined {
  if (entry.primary_platform) return entry.primary_platform;
  return declaredPlatforms(entry)[0];
}

function projRootOf(env: VersioningEnv): string {
  return join(env.home, '.local', 'share', 'dev-forge', 'projections');
}

function worktreeDir(env: VersioningEnv, entry: RegistryEntryV, platform: string): string | null {
  if (!entry.proj_rel) return null;
  const primary = primaryPlatformOf(entry);
  if (!primary) return null;
  return join(projRootOf(env), worktreePathFor(entry.proj_rel, platform, primary));
}

function truthFileSet(devforgeRoot: string, entry: RegistryEntryV): Array<{ treePath: string; content: Buffer }> {
  const out: Array<{ treePath: string; content: Buffer }> = [];
  for (const rel of entry.truth_files ?? []) {
    const abs = join(devforgeRoot, 'assets', rel);
    if (!existsSync(abs)) continue;
    out.push({ treePath: peelRel(entry, rel), content: readFileSync(abs) });
  }
  return out;
}

function assetsReason(devforgeRoot: string): string {
  try {
    return execFileSync('git', ['-C', join(devforgeRoot, 'assets'), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'no-commit';
  }
}

export interface VersioningAssetView {
  assetId: string;
  kind: string;
  name: string;
  declaredPlatforms: string[];
  truthFiles: string[];
  projRel: string | null;
}

export function listVersioningAssets(env: VersioningEnv): VersioningAssetView[] {
  const reg = loadForgeRegistry(env.devforgeRoot);
  return Object.entries(reg)
    .map(([assetId, e]) => ({
      assetId,
      kind: e.kind ?? 'unknown',
      name: e.name ?? assetId,
      declaredPlatforms: declaredPlatforms(e),
      truthFiles: e.truth_files ?? [],
      projRel: e.proj_rel ?? null,
    }))
    .sort((a, b) => a.assetId.localeCompare(b.assetId));
}

/** 总览：树（truth/指针/漂移）+ 提交历史 + truth↔最大漂移平台之间的 diff */
export function versioningAssetOverview(assetId: string, env: VersioningEnv): Record<string, unknown> | null {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return null;
  const platforms = declaredPlatforms(entry);
  const exists = AssetTree.exists(assetId, env.versioningDeps);
  if (!exists) {
    return {
      assetId,
      kind: entry.kind ?? 'unknown',
      name: entry.name ?? assetId,
      declaredPlatforms: platforms,
      overview: { assetId, truthHash: null, pointers: platforms.map((p) => ({ platform: p, branch: `${PROJECTION_PREFIX}${p}`, hash: null })), branches: [] },
      commits: [],
      diff: '',
    };
  }
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const overview = tree.overview(platforms);
  const commits = tree.allCommits(200);
  // diff：优先取第一个漂移的投影（truth → projection）
  let diff = '';
  for (const p of overview.pointers) {
    if (p.drifted && p.hash) {
      diff = tree.diff(TRUTH_BRANCH, p.branch);
      break;
    }
  }
  return {
    assetId,
    kind: entry.kind ?? 'unknown',
    name: entry.name ?? assetId,
    declaredPlatforms: platforms,
    truthFiles: entry.truth_files ?? [],
    projRel: entry.proj_rel ?? null,
    overview,
    commits,
    diff,
  };
}

export interface VersioningResult {
  status: 'ok' | 'invalid' | 'unknown';
  ok: boolean;
  output: string;
  data?: Record<string, unknown>;
}

function err(message: string, status: VersioningResult['status'] = 'invalid'): VersioningResult {
  return { status, ok: false, output: message };
}

/** sync-truth：真源文件 → truth 分支；为每个声明平台建指针（缺 → truth tip） */
export function versioningSyncTruth(assetId: string, env: VersioningEnv): VersioningResult {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const files = truthFileSet(env.devforgeRoot, entry);
  if (files.length === 0) return err('truth_files 全部缺失：assets 仓里没有可同步的真源文件');
  const truthHash = tree.syncTruth(files, `sync: from truth assets@${assetsReason(env.devforgeRoot)}`) ?? tree.tip(TRUTH_BRANCH);
  for (const p of declaredPlatforms(entry)) {
    if (tree.tip(`${PROJECTION_PREFIX}${p}`) === null) tree.resetProjectionToTruth(p);
  }
  const overview = tree.overview(declaredPlatforms(entry));
  return { status: 'ok', ok: true, output: `truth=${truthHash?.slice(0, 12)}（${files.length} 文件）`, data: { truthHash, pointers: overview.pointers } };
}

export function versioningMaterialize(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  if (!entityPlatformValid(entry, platform)) return err(`平台未声明：${platform}（declared: ${declaredPlatforms(entry).join(', ') || '—'}）`);
  const dir = worktreeDir(env, entry, platform);
  if (!dir) return err('资产缺 proj_rel/声明平台，无法物化');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  if (tree.tip(`${PROJECTION_PREFIX}${platform}`) === null) return err(`投影指针不存在：${platform}（先 sync-truth 或建指针）`);
  const n = materialize(tree, platform, dir);
  return { status: 'ok', ok: true, output: `已物化 ${platform} → ${dir}（${n} 文件）`, data: { dir, files: n } };
}

function entityPlatformValid(entry: RegistryEntryV, platform: string): boolean {
  return declaredPlatforms(entry).includes(platform) || (entry.platforms ?? []).includes(platform);
}

export function versioningCapture(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const dir = worktreeDir(env, entry, platform);
  if (!dir || !existsSync(dir)) return err(`投影目录不存在：${platform}（先 materialize）`);
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const r = captureExternalChanges(tree, platform, dir);
  return {
    status: 'ok',
    ok: true,
    output: r.changed ? `捕获 ${r.changedFiles.length} 个文件改动 → ${r.hash?.slice(0, 12)}` : '无外部改动（投影与指针一致）',
    data: { changed: r.changed, hash: r.hash, changedFiles: r.changedFiles },
  };
}

export function versioningReplay(assetId: string, platform: string, hash: string, env: VersioningEnv): VersioningResult {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  if (!tree.hasBranch(TRUTH_BRANCH) && !tree.hasBranch(`${PROJECTION_PREFIX}${platform}`)) return err('该资产还没有版本树');
  const commit = tree.findCommit(hash);
  if (!commit) return err(`hash 不存在：${hash}`);
  tree.setBranchToCommit(`${PROJECTION_PREFIX}${platform}`, commit);
  return { status: 'ok', ok: true, output: `${platform} 指针 → ${commit.slice(0, 12)}`, data: { platform, hash: commit } };
}

/** adopt-truth：以投影为准 → 写回 assets 仓 truth_files（精准 add + commit）→ truth 分支同步 → 指针归位 */
export function versioningAdoptTruth(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const branch = `${PROJECTION_PREFIX}${platform}`;
  if (tree.tip(branch) === null) return err(`投影指针不存在：${platform}`);
  const files = tree.readTree(branch);
  const assetsRoot = join(env.devforgeRoot, 'assets');
  const written: string[] = [];
  for (const rel of entry.truth_files ?? []) {
    const treePath = peelRel(entry, rel);
    const content = files.get(treePath);
    if (!content) continue;
    const abs = join(assetsRoot, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
    written.push(rel);
  }
  if (written.length === 0) return err('投影分支里没有可采纳的 truth_files（分支树为空）');
  // 精准 add：只提交该资产的 truth_files（绝不 add -A）
  execFileSync('git', ['-C', assetsRoot, 'add', '--', ...written]);
  let rev = assetsReason(env.devforgeRoot);
  try {
    // 无 staged 差异时 git 以 1 退出 → 抛错进 catch；有差异则跳过 commit 分支体
    execFileSync('git', ['-C', assetsRoot, 'diff', '--cached', '--quiet']);
  } catch {
    execFileSync('git', ['-C', assetsRoot, '-c', 'user.name=forge', '-c', 'user.email=forge@local', 'commit', '-q', '-m', `adopt: ${assetId} from projection/${platform}`]);
    rev = assetsReason(env.devforgeRoot);
  }
  // 真源线同步 + 指针归位
  const truthHash = tree.syncTruth(
    truthFileSet(env.devforgeRoot, entry),
    `adopt: ${assetId} from projection/${platform} (assets@${rev})`
  ) ?? tree.tip(TRUTH_BRANCH);
  tree.resetProjectionToTruth(platform);
  return { status: 'ok', ok: true, output: `已采纳 ${platform} → assets@${rev}；truth=${truthHash?.slice(0, 12)}`, data: { rev, truthHash } };
}

export function versioningDeletePointer(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = loadForgeRegistry(env.devforgeRoot);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const removed = tree.deleteProjection(platform);
  const dir = worktreeDir(env, entry, platform);
  const dirRemoved = dir ? removeWorktree(dir) : false;
  return { status: 'ok', ok: true, output: `删除投影 ${platform}：分支=${removed ? '删' : '无'} 目录=${dirRemoved ? '删' : '无'}`, data: { branchRemoved: removed, dirRemoved } };
}
