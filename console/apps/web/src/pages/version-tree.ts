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

/** 指针行状态：无指针 → 未建；git 侧分叉 → 漂移（投影 +a/-b）；一致 → ok */
export function pointerBadgeTone(p: VPointer): 'off' | 'warn' | 'ok' {
  if (p.hash == null) return 'off';
  return p.drifted ? 'warn' : 'ok';
}

export function pointerStatusText(p: VPointer): string {
  return pointerSummary(p);
}

export interface VOverview {
  assetId: string;
  truthHash: string | null;
  pointers: VPointer[];
  branches: Array<{ name: string; hash: string }>;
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
  /** 文件类型徽标（按 treePath 后缀通用判断；非 md/json 为 null） */
  fileKind: 'md' | 'json' | null;
  /** 包装资产成员（路径为包装文件或所属组合为包装 kind，ADR-0008/0012 类 2） */
  wrapper: boolean;
  /** 包装来源注记：包装文件 · 正文 / 包装文件 · 内容视图 */
  wrapperNote?: string;
}

/** 包装 kind（ADR-0012 类 2）：所属组合为这些 kind 时成员按包装资产注记 */
const WRAPPER_KINDS = new Set(['agent', 'skill', 'autopilot-registration', 'mcp-endpoint']);
/** 包装文件路径（kindFileShape 产物；按 basename 通用识别） */
const WRAPPER_FILES = new Set(['agent.md', 'agent.json', 'SKILL.md', 'skill.json', 'registration.json', 'endpoint.json']);

function baseName(path: string): string {
  const seg = path.split('/');
  return seg[seg.length - 1] ?? path;
}

/** 文件类型徽标：按路径后缀判断（.md → md、.json → json，其余不显示） */
export function fileKindOf(treePath: string): 'md' | 'json' | null {
  const lower = treePath.toLowerCase();
  if (lower.endsWith('.md')) return 'md';
  if (lower.endsWith('.json')) return 'json';
  return null;
}

/** 包装成员判定：路径命中包装文件或所属组合 kind 为包装 kind */
export function isWrapperMember(treePath: string, kind = ''): boolean {
  return WRAPPER_KINDS.has(kind) || WRAPPER_FILES.has(baseName(treePath));
}

/** 成员是否属于类 3 段级通道组合（组合 ref 为 hook:* 或成员含 hooks-registration.json） */
export function isChannelComposition(assetId: string, members: VMember[] = []): boolean {
  return assetId.startsWith('hook:') || members.some((m) => baseName(m.treePath) === 'hooks-registration.json' || baseName(m.rel) === 'hooks-registration.json');
}

/** members + usage → 成员行（rel 排序；consistent = 各指针 truthSha == pointers[p]） */
export function memberRows(members: VMember[], usage: VUsage, currentRef = '', kind = ''): VMemberRow[] {
  const rows = members.map((m) => {
    const perPlatform = Object.entries(m.pointers ?? {});
    const consistent = perPlatform.length === 0 ? true : perPlatform.every(([, sha]) => sha === m.truthSha256);
    const u = usage[m.rel];
    const fileKind = fileKindOf(m.treePath);
    const wrapper = isWrapperMember(m.treePath, kind);
    return {
      rel: m.rel,
      short: m.truthSha256.slice(0, 10),
      consistent,
      shared: u?.shared ?? false,
      sharedWith: (u?.refs ?? []).filter((r) => r !== currentRef),
      fileKind,
      wrapper,
      ...(wrapper ? { wrapperNote: fileKind === 'json' ? '包装文件 · 内容视图' : '包装文件 · 正文' } : {}),
    };
  });
  return rows.sort((a, b) => a.rel.localeCompare(b.rel));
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
