// 声明通道（declare，ADR-0011：intake 收编退役为 declare 动作）：
// 人工对未声明文件/资产生成 registry.d 声明（truthId）→ overlay 盖 declared 归属。
//
// 纯逻辑层（本文件）：确认单生成（declaration YAML 文本 + 校验）；不碰磁盘。
// 落盘执行在服务端 declare-action / app 路由（registry-edit 同一通道，先备份）。
//
// 目标两种形状（ADR-0011 决策 2，同一本账的两种条目）：
// - assetId：单文件条目 match.ids [assetId]（现状行为）
// - path：按文件整领 match.pathPrefix <精确路径>（认领该文件当前与未来全部段记录）
import { registryEntrySchema } from '@forge/schema';
import type { RegistryEntry } from '../store/overlay.js';

/** declare 只需要 entry 的 id/match（引擎全量 RegistryEntry 满足；精简形状 match 缺省 = 永不匹配） */
export type IntakeEntry = { id: string; match?: RegistryEntry['match'] };

/** 声明目标（调用方从资产行/文件行构造；存在性由调用方对当前采集校验） */
export interface DeclareTarget {
  /** assetId 模式：单文件条目 match.ids [assetId]；truthId 缺省从 id 的 name 段派生 */
  assetId?: string;
  /** path 模式：按文件整领 match.pathPrefix <精确路径>；truthId 缺省从 basename 派生 */
  path?: string;
  /** 目标资产 kind（assetId 模式由调用方从资产带出；confirm.kind 与其相同则 entry 省略 kind 键） */
  kind?: string;
  /** platforms 缺省（调用方带出目标资产自声明 platforms；空 = 不参与平台对账，entry 省略 platforms 键） */
  platforms?: string[];
}

export interface IntakeConfirm {
  /** 目标 registry.d 条目 id（truthId）；缺省 = assetId 的 name 段或 path 的 basename（defaultTruthId 风格） */
  truthId?: string;
  /** kind 覆盖（缺省不写 kind 键 = 不覆盖命中资产 kind） */
  kind?: string;
  /** 声明的平台归属（缺省沿用目标自声明 platforms；空 = 不参与平台对账） */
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

function defaultTruthId(target: DeclareTarget): string {
  const raw =
    target.assetId !== undefined
      ? target.assetId.slice(target.assetId.indexOf(':') + 1)
      : (target.path ?? '').split('/').pop() ?? '';
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'declare';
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
 * 确认单 → registry.d entry（校验 truthId 唯一且符合 entry 契约；返回可直接追加的 YAML）。
 * 返回 { ok:false, error } 时原因面向调用方（truthId 冲突/非法平台/目标形状不符/契约不符）。
 * 存在性校验在调用方（对当前采集的 assets 按 id 或 source.path 查），本函数只做纯逻辑。
 */
export function confirmIntake(
  confirm: IntakeConfirm,
  target: DeclareTarget,
  entries: IntakeEntry[]
): { ok: true; declaration: IntakeDeclaration } | { ok: false; error: string } {
  if ((target.assetId !== undefined) === (target.path !== undefined)) {
    return { ok: false, error: '声明目标必须二选一：assetId 或 path' };
  }
  const id = (confirm.truthId ?? '').trim() || defaultTruthId(target);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) {
    return { ok: false, error: `truthId 非法（仅字母数字 . _ -，首字符字母数字）：${id}` };
  }
  if (entries.some((e) => e.id === id)) {
    return { ok: false, error: `truthId 已被占用：${id}（已有 entry 同名，请另取名或合并）` };
  }
  const match = target.assetId !== undefined ? { ids: [target.assetId] } : { pathPrefix: target.path };
  const kind = confirm.kind ?? target.kind;
  const platforms = confirm.platforms ?? target.platforms ?? [];
  const entry: Record<string, unknown> = {
    id,
    match,
    ...(kind !== undefined && kind !== target.kind ? { kind } : {}),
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
