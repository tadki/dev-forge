// 资产版本树服务端动作层（资产模型 v2）：组合解析归 @forge/collectors 的 composition resolver（单一实现），
// 本层只做仲裁动作（confirm 门）与库基线同步；纯树操作归 @forge/versioning。
// 端点：GET /api/versioning/assets（列表）/ GET /api/versioning/assets/:assetId（总览+历史+diff）/
//       POST :assetId/sync-truth | materialize | capture | replay | adopt-truth | delete-pointer（均 confirm 门）
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { AssetTree, captureExternalChanges, materialize, removeWorktree, TRUTH_BRANCH, PROJECTION_PREFIX, type VersioningDeps } from '@forge/versioning';
import {
  fileUsageIndex,
  loadCompositionRegistry,
  memberFileSet,
  peelMember,
  projectionDirFor,
  declaredPlatforms as compositionPlatforms,
  primaryPlatform as primaryPlatformOf,
  type CompositionEntry,
  type ReconcileItem,
} from '@forge/collectors';

export type RegistryEntryV = CompositionEntry;

export interface VersioningEnv {
  devforgeRoot: string;
  home: string;
  /** 资产库根（truth_files 相对它解析）；缺省 = <devforge>/assets（当前生产布局） */
  assetRoot?: string;
  /** 投影区根；缺省 ~/.local/share/dev-forge/projections */
  projectionsRoot?: string;
  /** forge ref 注册表路径；缺省 <devforge>/forge-registry.json */
  forgeRegistry?: string;
  versioningDeps: VersioningDeps;
  /** 采集到的资产摘要（清单 = registry ∪ treeRoot 命中树 ∪ 漂移锚定资产；缺省只列 registry） */
  knownAssets?: () => Array<{ id: string; kind: string; name: string; platforms: string[] }>;
}

export interface VersioningEndpointsDeps {
  env: () => VersioningEnv;
}

export function loadForgeRegistry(devforgeRoot: string, registryPath?: string): Record<string, RegistryEntryV> {
  return loadCompositionRegistry(registryPath ?? join(devforgeRoot, 'forge-registry.json'));
}

function registryOf(env: VersioningEnv): Record<string, RegistryEntryV> {
  return loadForgeRegistry(env.devforgeRoot, env.forgeRegistry);
}

function assetsRootOf(env: VersioningEnv): string {
  // assetRoot 缺省 = devforge（框架仓根，ConsoleConfig 兼容默认）→ 生产布局下 assets 是嵌套仓
  if (env.assetRoot && env.assetRoot !== env.devforgeRoot) return env.assetRoot;
  return join(env.devforgeRoot, 'assets');
}

/** 资产声明的平台（指针数 = 声明平台数，Owner 语义）；缺省 platforms → 无指针（truth only） */
export function declaredPlatforms(entry: RegistryEntryV): string[] {
  return compositionPlatforms(entry);
}

function projRootOf(env: VersioningEnv): string {
  return env.projectionsRoot ?? join(env.home, '.local', 'share', 'dev-forge', 'projections');
}

function worktreeDir(env: VersioningEnv, entry: RegistryEntryV, platform: string): string | null {
  if (!entry.proj_rel) return null;
  const primary = primaryPlatformOf(entry);
  if (!primary) return null;
  return projectionDirFor(projRootOf(env), entry.proj_rel, platform, primary);
}

/** 库基线文件集：缺失成员显式返回（不静默过滤），调用方决定报错措辞 */
function truthFileSet(env: VersioningEnv, entry: RegistryEntryV): {
  files: Array<{ treePath: string; content: Buffer }>;
  missing: string[];
} {
  const missing: string[] = [];
  const files = memberFileSet(entry, assetsRootOf(env), { onMissing: (rel) => missing.push(rel) }).map(
    ({ treePath, content }) => ({ treePath, content })
  );
  return { files, missing };
}

function assetsReason(env: VersioningEnv): string {
  try {
    return execFileSync('git', ['-C', assetsRootOf(env), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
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
  /** 对账锚定到该资产的漂移条数（左侧列表的漂移标记） */
  driftCount: number;
}

function sanitizeTreeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

// —— 对账（store-drift）→ 资产版本树锚定 ——
// 两套机制的「比较什么」不同（reconcile = 库内副本指纹 vs 采集实际；版本树 = git truth 分支 vs projection/* 指针），
// 但「truth 不一致的投影部署」用户只该看到一处：把对账 item 按 assetId 归到对应资产的指针行上，
// /api/reconcile 里同条目不再单独列（前端用 itemAnchored 判据过滤）。

/**
 * 对账条目锚定的资产 id（多锚：跨平台副本漂移锚定到两侧资产）。
 * 规则：漂移类条目（store/content/patch-drift，即带真源↔生产对比的）按
 *   - store-drift：key = "store:<assetId>"
 *   - 其余：copies[].assetId（排除 custom:/registry: 派生伪资产）
 * 非漂移类（声明/名册/覆盖集）返回 []，仍归 /api/reconcile 通用区。
 */
export function reconcileItemAssetIds(item: Pick<ReconcileItem, 'key' | 'type' | 'copies'>): string[] {
  if (item.type !== 'store-drift' && item.type !== 'content-drift' && item.type !== 'patch-drift') return [];
  const ids = new Set<string>();
  if (item.type === 'store-drift' && item.key.startsWith('store:')) ids.add(item.key.slice('store:'.length));
  if (item.type !== 'store-drift') {
    for (const c of item.copies ?? []) {
      if (!c.assetId.startsWith('custom:') && !c.assetId.startsWith('registry:')) ids.add(c.assetId);
    }
  }
  return [...ids];
}

/** 单锚便捷形式（/api/reconcile 的 anchored 标记用；多锚条目任一命中即 anchored） */
export function reconcileItemAssetId(item: Pick<ReconcileItem, 'key' | 'type' | 'copies'>): string | null {
  return reconcileItemAssetIds(item)[0] ?? null;
}

/** 对账条目锚定到哪个平台指针：platform 字段（"multica" / "multica+claude-code"）；local/空 → 无指针（只挂资产级） */
function reconcileItemPlatforms(item: Pick<ReconcileItem, 'type' | 'platform' | 'key' | 'copies'>): string[] {
  if (reconcileItemAssetIds(item).length === 0) return [];
  const p = item.platform ?? '';
  if (!p || p === 'local') return [];
  return p.split('+').map((s) => s.trim()).filter(Boolean);
}

/** 对账条目 → 版本树详情里挂给前端的指针事件（转结构，不再带对账原始字段命名） */
function toVersioningDrift(item: ReconcileItem): VersioningDriftEvent {
  const targets = reconcileItemPlatforms(item);
  return {
    key: item.key,
    name: item.name,
    detail: item.detail,
    targets,
    diff: item.diff ?? [],
    splitRows: item.splitRows,
    copies: item.copies,
    actions: item.actions,
    ...(item.relatedKeys ? { relatedKeys: item.relatedKeys } : {}),
  };
}

export interface VersioningDriftEvent {
  key: string;
  name: string;
  detail: string;
  /** 该漂移影响哪些平台指针（"multica" / 多平台）；空 = 无指针（资产级） */
  targets: string[];
  diff: string[];
  splitRows?: ReconcileItem['splitRows'];
  copies: ReconcileItem['copies'];
  actions: ReconcileItem['actions'];
  relatedKeys?: string[];
}

/**
 * 版本树资产清单：注册表（forge-registry.json）是核心组合资产（truth_files 闭包）的显式清单；
 * 其余采集资产（skill/agent/hook-registration/...）的版本树由影子/投影采集器按资产 id 建在 treeRoot 下
 * （目录名 = sanitize(assetId)）。清单 = registry ∪ versioningRoot 下的树 ∪ 对账锚定的自建资产。
 */
export function listVersioningAssets(env: VersioningEnv, reconcileItems: ReconcileItem[] = []): VersioningAssetView[] {
  const reg = registryOf(env);
  const knownById = new Map((env.knownAssets?.() ?? []).map((a) => [a.id, a]));
  const knownIds = new Set<string>(Object.keys(reg));
  const treeDir = env.versioningDeps.treeRoot;
  const treeDirs = existsSync(treeDir)
    ? new Set(
        readdirSync(treeDir)
          .filter((n) => n.endsWith('.git'))
          .map((n) => n.slice(0, -4))
      )
    : new Set<string>();

  const driftCountOf = (id: string) =>
    reconcileItems.filter((it) => reconcileItemAssetIds(it).includes(id)).length;
  const fromRegistry = Object.entries(reg).map(([assetId, e]) => ({
    assetId,
    kind: e.kind ?? 'unknown',
    name: e.name ?? assetId,
    declaredPlatforms: declaredPlatforms(e),
    truthFiles: e.truth_files ?? [],
    projRel: e.proj_rel ?? null,
    driftCount: driftCountOf(assetId),
  }));

  const extra = new Map<string, VersioningAssetView>();
  const addExtra = (id: string) => {
    if (knownIds.has(id) || extra.has(id)) return;
    const entry = reg[id];
    const ka = knownById.get(id);
    extra.set(id, {
      assetId: id,
      kind: entry?.kind ?? ka?.kind ?? id.split(':')[0] ?? 'unknown',
      name: entry?.name ?? ka?.name ?? (id.split(':').slice(1).join(':') || id),
      declaredPlatforms: entry ? declaredPlatforms(entry) : (ka?.platforms ?? []),
      truthFiles: entry?.truth_files ?? [],
      projRel: entry?.proj_rel ?? null,
      driftCount: driftCountOf(id),
    });
  };
  for (const id of knownById.keys()) {
    if (treeDirs.has(sanitizeTreeId(id))) addExtra(id);
  }
  for (const item of reconcileItems) {
    for (const id of reconcileItemAssetIds(item)) addExtra(id);
  }
  // 未采集到（目录有树但无采集资产）的树不展示，避免与采集视图错位
  return [...fromRegistry, ...extra.values()].sort((a, b) => a.assetId.localeCompare(b.assetId));
}

/**
 * 总览：树（truth/指针/漂移）+ 提交历史 + truth↔最大漂移平台之间的 diff + 对账锚定的漂移事件。
 * reconcileItems 中锚定到本资产的条目（store-drift 等）挂在 drifts 里；无 git 树但被对账锚定的资产也返回
 * （drifts 非空；overview 用占位指针，由前端按 drifts 渲染）。
 */
export function versioningAssetOverview(assetId: string, env: VersioningEnv, reconcileItems: ReconcileItem[] = []): Record<string, unknown> | null {
  const reg = registryOf(env);
  const entry = reg[assetId];
  const exists = AssetTree.exists(assetId, env.versioningDeps);
  const ownDrifts = reconcileItems.filter((it) => reconcileItemAssetIds(it).includes(assetId)).map(toVersioningDrift);
  const known = env.knownAssets?.().find((a) => a.id === assetId);
  if (!entry && !exists && ownDrifts.length === 0) return null;
  const shadowOnly = !entry;

  if (shadowOnly && !exists) {
    // 无 git 树、但被对账锚定的自建资产（如 agent/skill/hook 的库副本漂移）：只有漂移事件可看
    const kind = known?.kind ?? assetId.split(':')[0] ?? 'unknown';
    const platforms = [...new Set(ownDrifts.flatMap((d) => d.targets))];
    return {
      assetId,
      kind,
      name: known?.name ?? (assetId.split(':').slice(1).join(':') || assetId),
      declaredPlatforms: platforms,
      truthFiles: [],
      projRel: null,
      shadowOnly: true,
      members: [],
      usage: {},
      overview: { assetId, truthHash: null, pointers: platforms.map((p) => ({ platform: p, branch: `${PROJECTION_PREFIX}${p}`, hash: null })), branches: [] },
      commits: [],
      diff: '',
      drifts: ownDrifts,
    };
  }

  if (shadowOnly) {
    const tree = AssetTree.open(assetId, env.versioningDeps);
    const branches = tree.branches();
    const platforms = branches
      .filter((b) => b.name.startsWith(PROJECTION_PREFIX))
      .map((b) => b.name.slice(PROJECTION_PREFIX.length));
    const overview = tree.overview(platforms);
    const commits = tree.allCommits(200);
    let diff = '';
    for (const p of overview.pointers) {
      if (p.drifted && p.hash) {
        diff = tree.diff(TRUTH_BRANCH, p.branch);
        break;
      }
    }
    const kind = known?.kind ?? (assetId.split(':')[0] || 'unknown');
    const truthTip = tree.tip(TRUTH_BRANCH);
    const truthFiles = truthTip ? [...tree.readTree(TRUTH_BRANCH).keys()] : [];
    return {
      assetId,
      kind,
      name: known?.name ?? (assetId.split(':').slice(1).join(':') || assetId),
      declaredPlatforms: platforms,
      truthFiles,
      projRel: null,
      shadowOnly: true,
      members: [],
      usage: {},
      overview,
      commits,
      diff,
      drifts: ownDrifts,
    };
  }

  const e = entry!;
  // 平台指针集合：声明平台 ∪ 对账漂移影响的平台（对账可能发现未声明平台的漂移）
  const declared = declaredPlatforms(e);
  const platforms = [...new Set([...declared, ...ownDrifts.flatMap((d) => d.targets)])];
  const usage = memberUsage(env, assetId, e);
  if (!exists) {
    return {
      assetId,
      kind: e.kind ?? 'unknown',
      name: e.name ?? assetId,
      declaredPlatforms: platforms,
      truthFiles: e.truth_files ?? [],
      members: [],
      usage,
      overview: { assetId, truthHash: null, pointers: platforms.map((p) => ({ platform: p, branch: `${PROJECTION_PREFIX}${p}`, hash: null })), branches: [] },
      commits: [],
      diff: '',
      drifts: ownDrifts,
    };
  }
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const overview = tree.overview(platforms);
  const commits = tree.allCommits(200);
  const memberHashes = treeMembers(tree, e, overview.pointers);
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
    kind: e.kind ?? 'unknown',
    name: e.name ?? assetId,
    declaredPlatforms: platforms,
    truthFiles: e.truth_files ?? [],
    projRel: e.proj_rel ?? null,
    members: memberHashes,
    usage,
    overview,
    commits,
    diff,
    drifts: ownDrifts,
  };
}

/** 共享件用量：成员 rel → 声明它的 ref 列表（从 registry 派生，不手写） */
function memberUsage(env: VersioningEnv, assetId: string, entry: RegistryEntryV): Record<string, { refs: string[]; shared: boolean }> {
  const idx = fileUsageIndex(registryOf(env));
  const out: Record<string, { refs: string[]; shared: boolean }> = {};
  for (const rel of entry.truth_files ?? []) {
    const refs = idx.get(rel) ?? [assetId];
    out[rel] = { refs, shared: refs.length > 1 };
  }
  return out;
}

/** 成员清单：每个 treePath 在 truth（库基线）与各指针 tip 的 sha256（空 = 该 rev 无此成员） */
function treeMembers(
  tree: AssetTree,
  entry: RegistryEntryV,
  pointers: Array<{ platform: string; branch: string; hash: string | null }>
): Array<{ rel: string; treePath: string; truthSha256: string | null; pointers: Record<string, string | null> }> {
  const sha = (content: Buffer) => createHash('sha256').update(content).digest('hex');
  const out: Array<{ rel: string; treePath: string; truthSha256: string | null; pointers: Record<string, string | null> }> = [];
  const truthTip = tree.tip(TRUTH_BRANCH);
  for (const rel of entry.truth_files ?? []) {
    const treePath = peelMember(entry, rel);
    const truthBlob = truthTip ? tree.readFile(TRUTH_BRANCH, treePath) : null;
    const ptr: Record<string, string | null> = {};
    for (const p of pointers) {
      const blob = p.hash ? tree.readFile(p.branch, treePath) : null;
      ptr[p.platform] = blob ? sha(blob) : null;
    }
    out.push({ rel, treePath, truthSha256: truthBlob ? sha(truthBlob) : null, pointers: ptr });
  }
  return out;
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

/** sync-truth：库基线同步（组合成员@库 → truth 分支）；缺失成员显式报错；为每个声明平台建指针（缺 → truth tip） */
export function versioningSyncTruth(assetId: string, env: VersioningEnv): VersioningResult {
  const reg = registryOf(env);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const { files, missing } = truthFileSet(env, entry);
  if (missing.length > 0) return err(`registry 成员在库中缺失：${missing.join(', ')}（补齐 assets 仓或修正 forge-registry.json）`);
  if (files.length === 0) return err('truth_files 为空或全部缺失：assets 仓里没有可同步的成员文件');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const truthHash = tree.syncTruth(files, `sync: from truth assets@${assetsReason(env)}`) ?? tree.tip(TRUTH_BRANCH);
  for (const p of declaredPlatforms(entry)) {
    if (tree.tip(`${PROJECTION_PREFIX}${p}`) === null) tree.resetProjectionToTruth(p);
  }
  const overview = tree.overview(declaredPlatforms(entry));
  return { status: 'ok', ok: true, output: `truth=${truthHash?.slice(0, 12)}（${files.length} 文件）`, data: { truthHash, pointers: overview.pointers } };
}

export function versioningMaterialize(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = registryOf(env);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  if (!entityPlatformValid(entry, platform)) return err(`平台未声明：${platform}（declared: ${declaredPlatforms(entry).join(', ') || '—'}）`);
  const dir = worktreeDir(env, entry, platform);
  if (!dir) return err('资产缺 proj_rel/声明平台，无法物化');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  if (tree.tip(`${PROJECTION_PREFIX}${platform}`) === null) return err(`投影指针不存在：${platform}（先 sync-truth 或建指针）`);
  // 闭包完整性：投影分支必须含全部声明成员（缺 = 分支是旧布局/欠声明，显式报错而非物化出残缺投影）
  const missing = (entry.truth_files ?? []).filter((rel) => !tree.readTree(`${PROJECTION_PREFIX}${platform}`).has(peelMember(entry, rel)));
  if (missing.length > 0) return err(`投影分支缺少成员：${missing.join(', ')}（先 sync-truth 更新基线再物化）`);
  const n = materialize(tree, platform, dir);
  return { status: 'ok', ok: true, output: `已物化 ${platform} → ${dir}（${n} 文件）`, data: { dir, files: n } };
}

function entityPlatformValid(entry: RegistryEntryV, platform: string): boolean {
  return declaredPlatforms(entry).includes(platform) || (entry.platforms ?? []).includes(platform);
}

export function versioningCapture(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = registryOf(env);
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
  const reg = registryOf(env);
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
/**
 * adopt-truth 三向语义（migration.md「投影历经 N 次版本后被采纳，怎么接上？」）：
 * - merge-base(truth, projection/<p>) = truth tip → 投影领先：fast-forward 采纳（投影内容即新真源）；
 * - merge-base = 投影 tip → 投影无新内容：no-op；
 * - 真分叉 → git merge-tree --write-tree 三向合并：单侧改动自动合成；双侧同段改动（真冲突）→
 *   409 + conflictedFiles 清单（真源不落盘，用户处理后重试）。
 */
export function versioningAdoptTruth(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = registryOf(env);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const branch = `${PROJECTION_PREFIX}${platform}`;
  if (tree.tip(branch) === null) return err(`投影指针不存在：${platform}`);
  const truthTip = tree.tip(TRUTH_BRANCH);
  const projTip = tree.tip(branch);
  const assetsRoot = assetsRootOf(env);
  const files = tree.readTree(branch);
  // 闭包完整性：投影分支必须含全部声明成员（缺 = 分支是旧布局，显式拒绝，防采纳出残缺真源）
  const missingInBranch = (entry.truth_files ?? []).filter((rel) => !files.has(peelMember(entry, rel)));
  if (missingInBranch.length > 0) return err(`投影分支缺少成员：${missingInBranch.join(', ')}（先 sync-truth 更新库基线再物化）`);
  const written: string[] = [];
  const writeFrom = (sourceTree: Map<string, Buffer>) => {
    for (const rel of entry.truth_files ?? []) {
      const treePath = peelMember(entry, rel);
      const content = sourceTree.get(treePath);
      if (!content) continue;
      const abs = join(assetsRoot, rel);
      mkdirSync(join(abs, '..'), { recursive: true });
      writeFileSync(abs, content);
      written.push(rel);
    }
  };
  // 守卫（与两仓 git 打架防线，Owner 2026-12-18）：assetsRoot 必须是独立 git 仓——
  // 若 git 指向上层仓（如 dev-forge 母仓），add/commit 会把资产误提交进母仓历史。
  const toplevel = (() => {
    try {
      return execFileSync('git', ['-C', assetsRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  })();
  if (!toplevel || toplevel !== assetsRoot) {
    return err(`assets 目录不是独立 git 仓（toplevel=${toplevel || 'none'} ≠ ${assetsRoot}）：拒绝 adopt，防误提交进外层仓`);
  }
  const base = truthTip && projTip ? tree.mergeBase(TRUTH_BRANCH, branch) : null;
  let mergeMode: 'fast-forward' | 'nothing-to-adopt' | 'three-way' = 'fast-forward';
  let sourceFiles = files;
  if (base && truthTip && projTip) {
    if (base === truthTip && truthTip !== projTip) {
      mergeMode = 'fast-forward'; // 投影领先：以投影为准（共同祖先即真源 tip）
    } else if (base === projTip) {
      mergeMode = 'nothing-to-adopt';
    } else {
      mergeMode = 'three-way';
    }
  }
  if (mergeMode === 'nothing-to-adopt') {
    return { status: 'ok', ok: true, output: '投影无领先真源的改动，无需采纳', data: { merge: mergeMode } };
  }
  if (mergeMode === 'three-way') {
    const m = tree.mergeTrees(TRUTH_BRANCH, branch);
    if (!m.clean) {
      return {
        status: 'invalid',
        ok: false,
        output: `三向合并冲突（${m.conflictedFiles.join(', ')}）：请处理后重试，或以真源为准重投（replay 到 truth）` ,
        data: { conflict: true, conflictedFiles: m.conflictedFiles },
      };
    }
    sourceFiles = tree.readTreeObject(m.treeHash);
  }
  writeFrom(sourceFiles);
  if (written.length === 0) return err('投影分支里没有可采纳的 truth_files（分支树为空）');
  // 精准 add：只提交该资产的 truth_files（绝不 add -A）
  execFileSync('git', ['-C', assetsRoot, 'add', '--', ...written]);
  let rev = assetsReason(env);
  try {
    // 无 staged 差异时 git 以 1 退出 → 抛错进 catch；有差异则走 commit 分支体
    execFileSync('git', ['-C', assetsRoot, 'diff', '--cached', '--quiet']);
  } catch {
    execFileSync('git', ['-C', assetsRoot, '-c', 'user.name=forge', '-c', 'user.email=forge@local', 'commit', '-q', '-m', `adopt: ${assetId} from projection/${platform}${mergeMode === 'three-way' ? ' (three-way merge)' : ''}`]);
    rev = assetsReason(env);
  }
  // 库基线同步 + 指针归位（merge 后投影内容 = 库基线内容 → 指针回 truth tip）
  const synced = truthFileSet(env, entry);
  if (synced.missing.length > 0) return err(`采纳后库基线同步失败，registry 成员缺失：${synced.missing.join(', ')}`);
  const truthHash = tree.syncTruth(
    synced.files,
    `adopt: ${assetId} from projection/${platform} (assets@${rev})`
  ) ?? tree.tip(TRUTH_BRANCH);
  tree.resetProjectionToTruth(platform);
  // 共享件波及提示：被采纳的成员里若有被其他组合声明的文件 → 提示其他壳会 stale/需重投
  const usage = memberUsage(env, assetId, entry);
  const impacted = written.filter((rel) => usage[rel]?.shared).flatMap((rel) => usage[rel]!.refs.filter((r) => r !== assetId));
  const impactNote = impacted.length > 0 ? `；共享件波及：${[...new Set(impacted)].join(', ')} 将 stale（重投或各自 adopt）` : '';
  return {
    status: 'ok',
    ok: true,
    output: `已采纳 ${platform}（${mergeMode}）→ assets@${rev}；truth=${truthHash?.slice(0, 12)}${impactNote}`,
    data: { rev, truthHash, merge: mergeMode, ...(impacted.length > 0 ? { impacted: [...new Set(impacted)] } : {}) },
  };
}

export function versioningDeletePointer(assetId: string, platform: string, env: VersioningEnv): VersioningResult {
  const reg = registryOf(env);
  const entry = reg[assetId];
  if (!entry) return err(`unknown asset: ${assetId}`, 'unknown');
  const tree = AssetTree.open(assetId, env.versioningDeps);
  const removed = tree.deleteProjection(platform);
  const dir = worktreeDir(env, entry, platform);
  const dirRemoved = dir ? removeWorktree(dir) : false;
  return { status: 'ok', ok: true, output: `删除投影 ${platform}：分支=${removed ? '删' : '无'} 目录=${dirRemoved ? '删' : '无'}`, data: { branchRemoved: removed, dirRemoved } };
}

/** 文件级历史：树内任意成员在任意 commit 的内容（组合壳的 files@rev 读面） */
export function versioningFileAtRev(
  assetId: string,
  rev: string,
  treePath: string,
  env: VersioningEnv
): { status: 'ok' | 'invalid' | 'unknown'; ok: boolean; output: string; data?: Record<string, unknown> } {
  const reg = registryOf(env);
  const entry = reg[assetId];
  if (!entry) return { status: 'unknown', ok: false, output: `unknown asset: ${assetId}` };
  const tree = AssetTree.open(assetId, env.versioningDeps);
  if (!tree.hasBranch(TRUTH_BRANCH) && tree.branches().length === 0) {
    return { status: 'invalid', ok: false, output: `该资产还没有版本树（先 sync-truth 建树）` };
  }
  const commit = tree.findCommit(rev);
  if (!commit) return { status: 'invalid', ok: false, output: `rev 不存在或不可达：${rev}` };
  const content = tree.readFile(commit, treePath);
  if (content === null) {
    return { status: 'invalid', ok: false, output: `成员不存在：${treePath}@${commit.slice(0, 12)}` };
  }
  const sha256 = createHash('sha256').update(content).digest('hex');
  return {
    status: 'ok',
    ok: true,
    output: `${treePath}@${commit.slice(0, 12)}（${content.length} bytes）`,
    data: { assetId, rev: commit, treePath, sha256, contentBase64: content.toString('base64') },
  };
}
