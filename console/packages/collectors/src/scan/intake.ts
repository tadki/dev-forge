// 收编流程（intake）MVP（Phase 4 批 4；设计见 docs/refactor/migration.md「扫描收编流程」）：
// 扫描发现「未归属/未声明」的自建资产 → 登记为候选 → 人工确认归属 → 生成 registry.d 声明（truthId）→ 入库。
//
// 纯逻辑层（本文件）：候选发现 + 确认单生成（declaration YAML 文本 + 校验）；不碰磁盘。
// 落盘执行在服务端 reconcile-action / app 路由（registry-edit 同一通道，先备份）。
//
// 归属口径：
// - 候选 = first-party 且 未被任何 registry.d 声明（payload.registry.declared !== true）
//   且 非采集器派生观测（requirePlatform：有平台归属；纯 local 资产无平台归属语义）且 kind 可入库（TRUTH_KINDS）。
// - 确认单 = registry.d entry：id（truthId）、match.ids [assetId]、kind（可覆盖）、platforms、meta。
//   id 必须满足 entry 契约；同一 candidate 确认过（registry 已有 match 命中）后候选自动消失。
import { registryEntrySchema, type Asset } from '@forge/schema';
import { isTruthKind } from '../core/store-content.js';
import { matchesRegistryEntry, type RegistryEntry } from '../store/overlay.js';

/** intake 只需要 entry 的 id/match（引擎全量 RegistryEntry 满足；精简形状 match 缺省 = 永不匹配） */
export type IntakeEntry = { id: string; match?: RegistryEntry['match'] };

export interface IntakeCandidate {
  /** 候选稳定 key：asset id（同一资产重复扫描 → 同一候选） */
  key: string;
  assetId: string;
  kind: string;
  name: string;
  sourcePath: string;
  platforms: string[];
  sha256?: string;
  /** 该资产为何算「未归属」：declared=false 或 平台未被覆盖（供 UI 展示决策依据） */
  reason: string;
}

export interface IntakeConfirm {
  /** 本单候选 key */
  key: string;
  /** 目标 registry.d 条目 id（truthId）；缺省 = 资产 id 的 name 段 */
  truthId: string;
  /** kind 覆盖（缺省沿用资产 kind） */
  kind?: string;
  /** 声明的平台归属（缺省沿用资产自声明 platforms；空 = 不参与平台对账） */
  platforms?: string[];
  /** 归属元数据（owner/category/lifecycle…） */
  meta?: Record<string, unknown>;
}

export interface IntakeDeclaration {
  /** truthId */
  id: string;
  /** 生成的 registry.d entry 片段（YAML 文本，可直接追加到 owned.yaml entries 列表） */
  yaml: string;
  entry: Record<string, unknown>;
}

// 观测/派生 kind 不是可收编资产：custom（聚合观测）、project（登记派生）、service（机器运行时对象）、env（脱敏配置观测）
const INTAKE_SKIP_KINDS = new Set(['custom', 'project', 'service', 'env']);
const INTAKE_SKIP_ID_PREFIXES = ['registry:unmatched-'];

/**
 * 候选发现（纯函数）：扫描 state.assets，找出「自建、内容型、未被任何 registry.d 声明覆盖」的平台资产。
 * - 被某条 entry 命中（哪怕只声明了 meta 没声明 platforms）→ 不算候选（已有归属记录）
 * - 观测/派生 kind（custom/project/service）不入候选：它们不是可收编的资产
 */
export function buildIntakeCandidates(assets: Asset[], entries: IntakeEntry[]): IntakeCandidate[] {
  const out: IntakeCandidate[] = [];
  for (const a of assets) {
    if ((a.payload as { registry?: { declared?: boolean } }).registry?.declared !== true) continue;
    if (!isTruthKind(a.kind)) continue;
    if (INTAKE_SKIP_KINDS.has(a.kind)) continue;
    if (INTAKE_SKIP_ID_PREFIXES.some((p) => a.id.startsWith(p))) continue;
    if (entries.some((e) => matchesRegistryEntry(a, e))) continue;
    if (a.platforms.length === 0) continue; // 无平台归属语义（adapter 等）不是「收编对象」
    const reg = (a.payload as { registry?: { declared?: boolean } }).registry;
    out.push({
      key: a.id,
      assetId: a.id,
      kind: a.kind,
      name: a.name,
      sourcePath: a.source.path,
      platforms: [...a.platforms].sort(),
      ...(a.source.sha256 ? { sha256: a.source.sha256 } : {}),
      reason: reg?.declared === true ? 'declared（未被任何 entry 的 match 覆盖）' : 'undeclared（自建未声明）',
    });
  }
  out.sort((x, y) => x.key.localeCompare(y.key));
  return out;
}

function defaultTruthId(assetId: string): string {
  const tail = assetId.slice(assetId.indexOf(':') + 1);
  return tail.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'intake';
}

function yamlScalar(v: unknown): string {
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(String(v));
}

function inlineMap(fields: Record<string, unknown>): string {
  const parts = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => (Array.isArray(v) ? `${k}: [${v.map(yamlScalar).join(', ')}]` : `${k}: ${yamlScalar(v)}`));
  return `{ ${parts.join(', ')} }`;
}

/** 渲染 registry.d entry 片段（与 owned.yaml 现有写法对齐：id/match/kind/platforms/meta 行） */
function renderEntryYaml(entry: Record<string, unknown>): string {
  const lines: string[] = [];
  lines.push(`  - id: ${yamlScalar(entry.id)}`);
  lines.push(`    match: ${inlineMap(entry.match as Record<string, unknown>)}`);
  if (entry.kind !== undefined) lines.push(`    kind: ${yamlScalar(entry.kind)}`);
  if (entry.sha256 !== undefined) lines.push(`    sha256: ${yamlScalar(entry.sha256)}`);
  if (entry.platforms !== undefined) lines.push(`    platforms: [${(entry.platforms as string[]).map(String).join(', ')}]`);
  if (entry.meta !== undefined) lines.push(`    meta: ${inlineMap(entry.meta as Record<string, unknown>)}`);
  lines.push('');
  return lines.join('\n');
}

/**
 * 确认单 → registry.d entry（校验 id 唯一且符合 entry 契约；返回可直接追加的 YAML）。
 * 返回 { ok:false, error } 时原因面向调用方（四成：id 冲突/无效平台/无此候选/契约不符）。
 */
export function confirmIntake(
  confirm: IntakeConfirm,
  candidate: IntakeCandidate | undefined,
  assets: Asset[],
  entries: IntakeEntry[]
): { ok: true; declaration: IntakeDeclaration } | { ok: false; error: string } {
  if (!candidate) return { ok: false, error: `候选不存在（可能已被声明）：${confirm.key}` };
  const id = (confirm.truthId ?? '').trim() || defaultTruthId(candidate.assetId);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) {
    return { ok: false, error: `truthId 非法（仅字母数字 . _ -，首字符字母数字）：${id}` };
  }
  if (entries.some((e) => e.id === id)) {
    return { ok: false, error: `truthId 已被占用：${id}（已有 entry 同名，请另取名或合并）` };
  }
  const asset = assets.find((a) => a.id === candidate.assetId);
  if (!asset) return { ok: false, error: `候选资产已不在当前采集中：${candidate.assetId}` };

  const kind = confirm.kind ?? candidate.kind;
  const platforms = confirm.platforms ?? candidate.platforms;
  const entry: Record<string, unknown> = {
    id,
    match: { ids: [candidate.assetId] },
    ...(kind !== candidate.kind ? { kind } : {}),
    ...(confirm.meta && Object.keys(confirm.meta).length > 0 ? { meta: confirm.meta } : {}),
    // platforms 为空 = 不参与平台对账：省略该键（不写空数组）
    ...(platforms.length > 0 ? { platforms } : {}),
  };
  // 契约校验：生成前过 registryEntrySchema（坏 entry 会让下次加载整个文件被跳过）
  const check = registryEntrySchema.safeParse(entry);
  if (!check.success) {
    const issue = check.error.issues[0];
    return { ok: false, error: `entry 契约不符：${issue.path.join('.') || '(root)'}: ${issue.message}` };
  }
  return { ok: true, declaration: { id, yaml: renderEntryYaml(entry), entry } };
}

/**
 * 把声明片段追加到 registry.d 文本末尾（保留原文件全部内容）。
 * entries 列表末尾追加：文件必须以 `entries:` 列表形式存在；否则报错让调用方选用写新文件。
 */
export function appendDeclaration(text: string, yamlFragment: string): { ok: true; text: string } | { ok: false; error: string } {
  if (!/^entries:\s*$/m.test(text)) {
    return { ok: false, error: 'registry 文件没有顶层 entries: 列表，无法追加（请指定自有 registry 文件）' };
  }
  const sep = text.endsWith('\n') ? '' : '\n';
  return { ok: true, text: `${text}${sep}${yamlFragment}` };
}
