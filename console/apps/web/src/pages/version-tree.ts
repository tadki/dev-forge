// 版本树页纯逻辑（可测）：把 /api/versioning 的返回整理成可视化数据。
// 历史树：每条分支（truth + projection/<platform>）的提交链按时间合并成 DAG 节点；
// 每个节点标出被哪些指针指向（多平台同 tip = 共用投影）。
export interface VCommit {
  hash: string;
  branch?: string;
  parents: string[];
  date: string;
  subject: string;
}

export interface VPointer {
  platform: string;
  branch: string;
  hash: string | null;
  ahead?: number;
  behind?: number;
  drifted?: boolean;
}

/** 指针行状态：无指针 → 未建；数据侧（reconcile）核对漂移 → 漂移（核对）；git 侧分叉 → 漂移（投影 +a/-b） */
export function pointerBadgeTone(p: VPointer, driftCount: number): 'off' | 'warn' | 'ok' {
  if (p.hash == null) return 'off';
  return p.drifted || driftCount > 0 ? 'warn' : 'ok';
}

export function pointerStatusText(p: VPointer, driftCount: number): string {
  if (p.hash == null && driftCount === 0) return '未建（待建指针）';
  if (driftCount > 0) return `${pointerSummary(p)} · 核对漂移 ${driftCount}`;
  return pointerSummary(p);
}

export interface VOverview {
  assetId: string;
  truthHash: string | null;
  pointers: VPointer[];
  branches: Array<{ name: string; hash: string }>;
}

/** 对账锚定到本资产的漂移事件（store-drift 等；版本树以漂移为目标）：targets = 受影响的平台指针 */
export interface VDrift {
  key: string;
  name: string;
  detail: string;
  targets: string[];
  diff: string[];
  splitRows?: Array<{ left: string | null; right: string | null; kind: 'same' | 'add' | 'del' }>;
  copies: Array<{ assetId: string; name: string; path: string; sha?: string; platforms: string[] }>;
  actions: Array<{
    id: string;
    direction: 'platform-to-local' | 'local-to-platform';
    label: string;
    executable: boolean;
    note?: string;
    steps: Array<{ type: string } & Record<string, unknown>>;
  }>;
  relatedKeys?: string[];
}

export interface VAssetDetail {
  assetId: string;
  kind: string;
  name: string;
  declaredPlatforms: string[];
  overview: VOverview;
  commits: VCommit[];
  diff: string;
  members?: VMember[];
  usage?: VUsage;
  /** 对账锚定的漂移事件（库副本 vs 生产实测）；与 git 指针漂移并列展示 */
  drifts?: VDrift[];
  /** 无 git 树、仅被对账锚定的资产（只有漂移事件） */
  shadowOnly?: boolean;
}

export interface TreeRow {
  hash: string;
  short: string;
  date: string;
  subject: string;
  /** 指向该节点的分支名（truth / projection/x / ...） */
  branches: string[];
  /** 指向该节点的平台名 */
  platforms: string[];
  isTruth: boolean;
  drifted: boolean;
}

/** 提交列表 → 历史树行（newest-first；同一 hash 多分支合并为一行） */
export function buildTreeRows(detail: VAssetDetail): TreeRow[] {
  const byHash = new Map<string, VCommit>();
  for (const c of detail.commits) if (!byHash.has(c.hash)) byHash.set(c.hash, c);
  const pointerByHash = new Map<string, string[]>();
  const platformByHash = new Map<string, string[]>();
  const truthHash = detail.overview.truthHash;
  if (truthHash) pointerByHash.set(truthHash, ['truth']);
  for (const p of detail.overview.pointers) {
    if (!p.hash) continue;
    platformByHash.set(p.hash, [...(platformByHash.get(p.hash) ?? []), p.platform]);
    pointerByHash.set(p.hash, [...(pointerByHash.get(p.hash) ?? []), p.branch]);
  }
  return [...byHash.values()]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((c) => ({
      hash: c.hash,
      short: c.hash.slice(0, 10),
      date: c.date,
      subject: c.subject,
      branches: [...new Set(pointerByHash.get(c.hash) ?? [])],
      platforms: [...new Set(platformByHash.get(c.hash) ?? [])],
      isTruth: c.hash === truthHash,
      drifted: (platformByHash.get(c.hash) ?? []).some((p) =>
        detail.overview.pointers.some((x) => x.platform === p && x.drifted)
      ),
    }));
}

/** 指针摘要文案：与真源一致 / 漂移（+a/-b）/ 未建 */
export function pointerSummary(p: VPointer): string {
  if (!p.hash) return '未建（待建指针）';
  if (!p.drifted) return '与真源一致';
  return `漂移（投影 +${p.ahead ?? 0} / 落后 ${p.behind ?? 0}）`;
}

/** diff 文本拆行（带 + - 前缀，供视图展示） */
export function diffLines(diff: string): string[] {
  return diff.split('\n').filter((l) => l.length > 0);
}

// —— v2 批 G 后补（成员/共享 badge）——
export interface VMember {
  rel: string;
  treePath: string;
  truthSha256: string;
  pointers: Record<string, string>;
  missing?: boolean;
}

export interface VUsage {
  [rel: string]: { refs: string[]; shared: boolean };
}

export interface VMemberRow {
  rel: string;
  short: string;
  /** 该成员在各平台指针中的指纹是否与 truth 一致（true = 一致） */
  consistent: boolean;
  /** 该成员被多个 ref 共享（组合件波及提示，批 D） */
  shared: boolean;
  sharedWith: string[];
}

/** members + usage → 成员行（rel 排序；consistent = 各指针 truthSha == pointers[p]） */
export function memberRows(members: VMember[], usage: VUsage, currentRef = ''): VMemberRow[] {
  const rows = members.map((m) => {
    const perPlatform = Object.entries(m.pointers ?? {});
    const consistent = perPlatform.length === 0 ? true : perPlatform.every(([, sha]) => sha === m.truthSha256);
    const u = usage[m.rel];
    return {
      rel: m.rel,
      short: m.truthSha256.slice(0, 10),
      consistent,
      shared: u?.shared ?? false,
      sharedWith: (u?.refs ?? []).filter((r) => r !== currentRef),
    };
  });
  return rows.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** 漂移事件 → 影响到的平台指针名（多平台展开；无 targets → 资产级，返回空数组） */
export function driftPlatforms(d: VDrift): string[] {
  return d.targets;
}

/** 平台指针行上的漂移事件：该平台命中的 store-drift（targets 含该平台） */
export function driftsOfPlatform(detail: Pick<VAssetDetail, 'drifts'>, platform: string): VDrift[] {
  return (detail.drifts ?? []).filter((d) => d.targets.includes(platform));
}

/** 资产级漂移（无 targets 的事件；或 targets 为空） */
export function assetDrifts(detail: Pick<VAssetDetail, 'drifts'>): VDrift[] {
  return (detail.drifts ?? []).filter((d) => d.targets.length === 0);
}

// —— 资产分类（左侧列表分组）——
/** 分类顺序：按资产模型 v2 的 kind 族排列 */
export const ASSET_KIND_ORDER = [
  'adapter',
  'autopilot',
  'hook',
  'script',
  'toolchain',
  'skill',
  'agent',
  'instruction',
  'service',
  'mcp-endpoint',
  'project',
  'patch',
  'env',
];

export interface KindGroup<T extends { kind: string }> {
  kind: string;
  items: T[];
}

/** 资产列表按 kind 分组（固定的 kind 顺序在前，其余按名称追加；组内按 assetId 排序） */
export function groupByKind<T extends { kind: string; assetId: string }>(items: T[]): KindGroup<T>[] {
  const byKind = new Map<string, T[]>();
  for (const it of items) byKind.set(it.kind, [...(byKind.get(it.kind) ?? []), it]);
  const known = ASSET_KIND_ORDER.filter((k) => byKind.has(k));
  const rest = [...byKind.keys()].filter((k) => !ASSET_KIND_ORDER.includes(k)).sort();
  return [...known, ...rest].map((kind) => ({
    kind,
    items: [...byKind.get(kind)!].sort((a, b) => a.assetId.localeCompare(b.assetId)),
  }));
}
