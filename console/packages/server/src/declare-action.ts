import { readFile, writeFile } from 'node:fs/promises';
import {
  appendDeclaration,
  writeFileWithBackup,
  confirmDeclare,
  loadRegistryEntries,
  type DeclareTarget,
  type RegistryEntry,
} from '@forge/collectors';
import type { Asset } from '@forge/schema';

/**
 * 声明动作（ADR-0011：intake 收编退役为 declare）：
 * assetId / path 目标 → confirmDeclare（纯逻辑校验/渲染）→ 备份 registry 文件 → 追加声明 → 读回校验（loadRegistryEntries）
 * → 校验失败回滚。写回后 engine 重采，目标文件/资产带上 declared 归属。
 * assetId 模式 = 单文件条目 match.ids [assetId]（现状行为）；
 * path 模式 = 按文件整领 match.pathPrefix <精确路径>（认领该文件当前与未来全部段记录）。
 * 不再有候选概念：asset/path 直接对当前采集 state 校验存在性。
 */
export interface DeclareExecDeps {
  assets: Asset[];
  entries: RegistryEntry[];
  /** 目标 registry.d 文件（默认 owned.yaml：console/registry.d/owned.yaml） */
  registryFile: string;
  /** 写入后读回校验（测试注入；默认真实 loadRegistryEntries 看 id 是否落地且无诊断） */
  verify?: (text: string, truthId: string) => Promise<boolean>;
}

export interface DeclareInput {
  assetId?: unknown;
  path?: unknown;
  truthId?: unknown;
  kind?: unknown;
  platforms?: unknown;
  meta?: unknown;
  confirm?: unknown;
}

export interface DeclareResult {
  status: 'ok' | 'invalid' | 'gone' | 'failed';
  ok: boolean;
  output: string;
  truthId?: string;
}

function parseInput(input: DeclareInput):
  | { ok: true; assetId?: string; path?: string; truthId?: string; kind?: string; platforms?: string[]; meta?: Record<string, unknown> }
  | { ok: false; error: string } {
  const assetId = typeof input.assetId === 'string' && input.assetId.trim() ? input.assetId.trim() : undefined;
  const path = typeof input.path === 'string' && input.path.trim() ? input.path.trim() : undefined;
  if ((assetId !== undefined) === (path !== undefined)) {
    return { ok: false, error: 'assetId 与 path 必须二选一（assetId = 单条目声明，path = 按文件整领）' };
  }
  const truthId = typeof input.truthId === 'string' && input.truthId.trim() ? input.truthId.trim() : undefined;
  const kind = typeof input.kind === 'string' && input.kind.trim() ? input.kind.trim() : undefined;
  if (input.platforms !== undefined && (!Array.isArray(input.platforms) || input.platforms.some((p) => typeof p !== 'string'))) {
    return { ok: false, error: 'platforms 必须是字符串数组' };
  }
  if (input.meta !== undefined && (typeof input.meta !== 'object' || input.meta === null || Array.isArray(input.meta))) {
    return { ok: false, error: 'meta 必须是对象' };
  }
  return { ok: true, assetId, path, truthId, kind, platforms: input.platforms as string[] | undefined, meta: input.meta as Record<string, unknown> | undefined };
}

async function defaultVerify(registryFile: string, truthId: string): Promise<boolean> {
  const dir = registryFile.slice(0, registryFile.lastIndexOf('/'));
  const loaded = await loadRegistryEntries(dir);
  const landed = loaded.entries.some((e) => e.id === truthId && e.file === registryFile);
  const clean = !loaded.diagnostics.some((d) => d.path === registryFile && d.level === 'error');
  return landed && clean;
}

/** assetId 模式目标：资产在当前采集中 → 声明目标（match.ids 单条目）；否则 null（调用方回 gone） */
function nullableTarget(assetId: string, assets: Asset[]): DeclareTarget | null {
  const asset = assets.find((a) => a.id === assetId);
  return asset ? { assetId: asset.id, kind: asset.kind, platforms: [...asset.platforms].sort() } : null;
}

export async function executeDeclare(input: DeclareInput, deps: DeclareExecDeps): Promise<DeclareResult> {
  if (input.confirm !== true) {
    return { status: 'invalid', ok: false, output: '写操作需要显式确认：confirm=true' };
  }
  const parsed = parseInput(input);
  if (!parsed.ok) return { status: 'invalid', ok: false, output: parsed.error };

  // 目标解析：assetId 模式对 state.assets 按 id 查；path 模式按 source.path 精确查（认领该文件全部记录）
  const atPath = parsed.assetId === undefined ? deps.assets.filter((a) => a.source.path === parsed.path) : [];
  const target: DeclareTarget | null = parsed.assetId !== undefined
    ? nullableTarget(parsed.assetId, deps.assets)
    : atPath.length > 0
      ? {
          path: parsed.path,
          // 文件可能装多条记录（段级/平台副本）：platforms 缺省 = 路径下全部记录平台的并集
          platforms: [...new Set(atPath.flatMap((a) => a.platforms))].sort(),
        }
      : null;
  if (!target) {
    return parsed.assetId !== undefined
      ? { status: 'gone', ok: false, output: `资产不在当前采集中（可能已被移除）：${parsed.assetId}` }
      : { status: 'invalid', ok: false, output: `path 不在当前采集中（必须是已采集文件的精确路径）：${parsed.path}` };
  }

  const confirmed = confirmDeclare(
    {
      ...(parsed.truthId !== undefined ? { truthId: parsed.truthId } : {}),
      ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
      ...(parsed.platforms !== undefined ? { platforms: parsed.platforms } : {}),
      ...(parsed.meta !== undefined ? { meta: parsed.meta } : {}),
    },
    target,
    deps.entries
  );
  if (!confirmed.ok) return { status: 'invalid', ok: false, output: confirmed.error };

  const { declaration } = confirmed;
  const original = await readFile(deps.registryFile, 'utf8');
  const appended = appendDeclaration(original, declaration.yaml);
  if (!appended.ok) return { status: 'invalid', ok: false, output: appended.error, truthId: declaration.id };

  // 备份→写文件走共享原语；registry 追加是文本拼接 + 读回校验回滚的特例，校验逻辑留在本动作
  const backup = await writeFileWithBackup(deps.registryFile, appended.text);

  const ok = await (deps.verify ?? ((_text: string, id: string) => defaultVerify(deps.registryFile, id)))(appended.text, declaration.id);
  if (!ok) {
    // 校验失败：回滚到写入前的原文件，不留半成品声明
    await writeFile(deps.registryFile, original, 'utf8');
    return { status: 'failed', ok: false, output: `写入后校验失败（truthId 未落地）：${declaration.id}，已回滚 registry 文件`, truthId: declaration.id };
  }
  return {
    status: 'ok',
    ok: true,
    output: `已声明 ${parsed.assetId ?? parsed.path} → truthId=${declaration.id}（追加到 ${deps.registryFile}，备份 ${backup?.split('/').pop() ?? '无'}）`,
    truthId: declaration.id,
  };
}
