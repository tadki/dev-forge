import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refNodeSchema, wrappedFileSchema, type Asset, type RefNode, type Relation } from '@forge/schema';
import { contentFingerprint, kindFileShape, wrappedFiles } from './store-content.js';

/**
 * 资产引用解析底座（ADR-0013，唯一实现）。
 * 引用写在消费方包装文件正文的 per-kind 类型化槽位里，本模块负责：
 * 槽位表 → 抽引用节点 → 解析 pin/浮动状态 → 派生 relations → registry refs 闭包检查。
 */

/**
 * kind → 引用槽位路径表。新 kind 加槽只改这张表（未登记 kind 视为无引用槽位）。
 * 槽位语法：`name[]` 取数组元素，`name.*` 取映射值；候选对象带顶层 `ref` 键时按 RefNode 解析。
 */
export const REF_SLOTS: Record<string, string[]> = {
  agent: ['skills[]', 'mcp.*'],
};

function slotValues(content: Record<string, unknown>, slot: string): unknown[] {
  if (slot.endsWith('[]')) {
    const value = content[slot.slice(0, -2)];
    return Array.isArray(value) ? value : [];
  }
  if (slot.endsWith('.*')) {
    const value = content[slot.slice(0, -2)];
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    return Object.values(value as Record<string, unknown>);
  }
  return [];
}

/** 带顶层 `ref` 键的对象才可能是引用节点；非法节点由 per-kind schema 校验拦截，不在索引层重复报错 */
function asRefNode(value: unknown): RefNode | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (!('ref' in value)) return null;
  const parsed = refNodeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** 从包装文件 JSON 内容按 kind 槽位抽取引用节点（与 refsOfAsset 同一抽槽实现） */
export function refsOfWrappedContent(kind: string, jsonContent: string): RefNode[] {
  const slots = REF_SLOTS[kind] ?? [];
  if (slots.length === 0) return [];
  const parsed: unknown = JSON.parse(jsonContent);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const content = parsed as Record<string, unknown>;
  const refs: RefNode[] = [];
  for (const slot of slots) {
    for (const value of slotValues(content, slot)) {
      const ref = asRefNode(value);
      if (ref) refs.push(ref);
    }
  }
  return refs;
}

/** 从资产内容视图抽取引用节点：复用 wrappedFiles 的 json 成员（contentView 序列化底座） */
export function refsOfAsset(asset: Asset): RefNode[] {
  const slots = REF_SLOTS[asset.kind] ?? [];
  if (slots.length === 0) return [];
  const shape = kindFileShape(asset.kind);
  const jsonFile = shape?.files.find((f) => f.serialize === 'json');
  if (!jsonFile) return [];
  const member = wrappedFiles(asset).find((f) => f.treePath === jsonFile.treePath);
  if (!member) return [];
  return refsOfWrappedContent(asset.kind, member.content);
}

export type RefResolutionStatus = 'dangling' | 'pin-match' | 'pin-behind' | 'floating';

export interface RefResolution {
  status: RefResolutionStatus;
  targetId: string;
}

/** 解析单条引用：目标缺失 → dangling；无 pin → floating；pin 与目标内容指纹相等 → pin-match，否则 pin-behind */
export function resolveRef(refNode: RefNode, assetsById: Map<string, Asset>): RefResolution {
  const targetId = refNode.ref;
  const target = assetsById.get(targetId);
  if (!target) return { status: 'dangling', targetId };
  if (!refNode.pin) return { status: 'floating', targetId };
  return {
    status: refNode.pin === contentFingerprint(target) ? 'pin-match' : 'pin-behind',
    targetId,
  };
}

/** 从资产内容引用派生 references relations（去重、剔除自引用） */
export function deriveRefRelations(assets: Asset[]): Relation[] {
  const seen = new Set<string>();
  const relations: Relation[] = [];
  for (const asset of assets) {
    for (const ref of refsOfAsset(asset)) {
      if (ref.ref === asset.id) continue;
      const key = `${asset.id}\0${ref.ref}\0references`;
      if (seen.has(key)) continue;
      seen.add(key);
      relations.push({ from: asset.id, to: ref.ref, type: 'references' });
    }
  }
  return relations;
}

export interface RegistryRefEntry {
  kind?: string;
  truth_files?: string[];
  refs?: string[];
}

/** refs 依赖图找环（DFS 三色；跳过自环，自引用由独立门禁报告），返回环路径数组 */
function detectRefCycles(edgesById: Map<string, Set<string>>, ids: string[]): string[][] {
  const color = new Map<string, 0 | 1 | 2>();
  const idSet = new Set(ids);
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const visit = (node: string): void => {
    color.set(node, 1);
    stack.push(node);
    const nexts = [...(edgesById.get(node) ?? [])].filter((n) => n !== node && idSet.has(n)).sort();
    for (const next of nexts) {
      const c = color.get(next) ?? 0;
      if (c === 0) {
        visit(next);
      } else if (c === 1) {
        const start = stack.indexOf(next);
        if (start === -1) continue;
        const cycle = [...stack.slice(start), next];
        const key = cycle.join('\0');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      }
    }
    stack.pop();
    color.set(node, 2);
  };
  for (const id of ids) {
    if ((color.get(id) ?? 0) === 0) visit(id);
  }
  return cycles;
}

/** 逐条检查 registry entry 的 refs 闭包 / 包装 schema / 自引用与环，返回 FAIL 文案数组（空 = 通过） */
export function checkRegistryRefs(
  entries: Record<string, RegistryRefEntry>,
  assetsRoot: string
): string[] {
  const fails: string[] = [];
  const ids = Object.keys(entries).sort();
  const edgesById = new Map<string, Set<string>>();

  for (const id of ids) {
    const entry = entries[id];
    const declared = new Set(entry.refs ?? []);
    const contentRefs = new Set<string>();
    const kind = entry.kind ?? '';
    const hasSlots = (REF_SLOTS[kind] ?? []).length > 0;
    const schema = wrappedFileSchema(kind);

    for (const file of entry.truth_files ?? []) {
      if (!file.endsWith('.json')) continue;
      if (!schema && !hasSlots) continue;
      const full = join(assetsRoot, file);
      let raw: string;
      try {
        raw = readFileSync(full, 'utf8');
      } catch (e) {
        fails.push(`FAIL ${id}: cannot read truth file ${file}: ${String(e).slice(0, 200)}`);
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        fails.push(`FAIL ${id}: invalid JSON in truth file ${file}: ${String(e).slice(0, 200)}`);
        continue;
      }
      if (schema) {
        const check = schema.safeParse(parsed);
        if (!check.success) {
          const issues = check.error.issues
            .slice(0, 5)
            .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
            .join('; ');
          fails.push(`FAIL ${id}: truth file ${file} schema invalid: ${issues}`);
        }
      }
      if (hasSlots) {
        for (const ref of refsOfWrappedContent(kind, raw)) contentRefs.add(ref.ref);
      }
    }

    if (declared.has(id) || contentRefs.has(id)) {
      fails.push(`FAIL ${id}: self-reference forbidden (refs include "${id}")`);
    }

    const missing = [...contentRefs].filter((r) => r !== id && !declared.has(r)).sort();
    if (missing.length > 0) {
      fails.push(`FAIL ${id}: content refs missing from entry.refs: ${missing.join(', ')}`);
    }

    for (const ref of [...declared].sort()) {
      if (ref === id) continue;
      const target = entries[ref];
      if (!target) {
        fails.push(`FAIL ${id}: ref "${ref}" target not found in registry entries`);
        continue;
      }
      const prefix = ref.includes(':') ? ref.slice(0, ref.indexOf(':')) : ref;
      if (target.kind !== prefix) {
        fails.push(
          `FAIL ${id}: ref "${ref}" kind mismatch: ref prefix "${prefix}" but target kind is "${String(target.kind)}"`
        );
      }
    }

    const edges = new Set<string>();
    for (const ref of declared) if (ref !== id) edges.add(ref);
    for (const ref of contentRefs) if (ref !== id) edges.add(ref);
    edgesById.set(id, edges);
  }

  for (const cycle of detectRefCycles(edgesById, ids)) {
    fails.push(`FAIL cycle: reference cycle: ${cycle.join(' -> ')}`);
  }
  return fails;
}
