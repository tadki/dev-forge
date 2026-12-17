import { copyFile, readFile, writeFile } from 'node:fs/promises';
import {
  appendDeclaration,
  buildIntakeCandidates,
  confirmIntake,
  loadRegistryEntries,
  type RegistryEntry,
} from '@forge/collectors';
import type { Asset } from '@forge/schema';

/**
 * 收编确认的动作层（Phase 4 批 4 intake MVP）：
 * 候选 key → confirmIntake（纯逻辑校验/渲染）→ 备份 registry 文件 → 追加声明 → 读回校验（loadRegistryEntries）
 * → 校验失败回滚。写回后 engine 重采，候选自然消失、资产带上 declared 归属。
 */
export interface IntakeExecDeps {
  assets: Asset[];
  entries: RegistryEntry[];
  /** 目标 registry.d 文件（默认 owned.yaml：console/registry.d/owned.yaml） */
  registryFile: string;
  /** 写入后读回校验（测试注入；默认真实 loadRegistryEntries 看 id 是否落地且无诊断） */
  verify?: (text: string, truthId: string) => Promise<boolean>;
}

export interface IntakeConfirmInput {
  key?: unknown;
  truthId?: unknown;
  kind?: unknown;
  platforms?: unknown;
  meta?: unknown;
  confirm?: unknown;
}

export interface IntakeResult {
  status: 'ok' | 'invalid' | 'gone' | 'failed';
  ok: boolean;
  output: string;
  truthId?: string;
}

function parseInput(input: IntakeConfirmInput):
  | { ok: true; key: string; truthId?: string; kind?: string; platforms?: string[]; meta?: Record<string, unknown> }
  | { ok: false; error: string } {
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  if (!key) return { ok: false, error: 'key 必填（候选 key，见 GET /api/intake/candidates）' };
  const truthId = typeof input.truthId === 'string' && input.truthId.trim() ? input.truthId.trim() : undefined;
  const kind = typeof input.kind === 'string' && input.kind.trim() ? input.kind.trim() : undefined;
  if (input.platforms !== undefined && (!Array.isArray(input.platforms) || input.platforms.some((p) => typeof p !== 'string'))) {
    return { ok: false, error: 'platforms 必须是字符串数组' };
  }
  if (input.meta !== undefined && (typeof input.meta !== 'object' || input.meta === null || Array.isArray(input.meta))) {
    return { ok: false, error: 'meta 必须是对象' };
  }
  return {
    ok: true,
    key,
    truthId,
    kind,
    platforms: input.platforms as string[] | undefined,
    meta: input.meta as Record<string, unknown> | undefined,
  };
}

async function defaultVerify(registryFile: string, truthId: string): Promise<boolean> {
  const dir = registryFile.slice(0, registryFile.lastIndexOf('/'));
  const loaded = await loadRegistryEntries(dir);
  const landed = loaded.entries.some((e) => e.id === truthId && e.file === registryFile);
  const clean = !loaded.diagnostics.some((d) => d.path === registryFile && d.level === 'error');
  return landed && clean;
}

export async function executeIntakeConfirm(input: IntakeConfirmInput, deps: IntakeExecDeps): Promise<IntakeResult> {
  if (input.confirm !== true) {
    return { status: 'invalid', ok: false, output: '写操作需要显式确认：confirm=true' };
  }
  const parsed = parseInput(input);
  if (!parsed.ok) return { status: 'invalid', ok: false, output: parsed.error };

  const candidates = buildIntakeCandidates(deps.assets, deps.entries);
  const candidate = candidates.find((c) => c.key === parsed.key);
  if (!candidate) {
    return { status: 'gone', ok: false, output: `候选不存在或已被声明：${parsed.key}（重取 /api/intake/candidates）` };
  }
  const confirmed = confirmIntake(
    {
      key: candidate.key,
      truthId: parsed.truthId ?? candidate.assetId.slice(candidate.assetId.indexOf(':') + 1).replace(/[^a-zA-Z0-9._-]+/g, '-'),
      ...(parsed.kind !== undefined ? { kind: parsed.kind } : {}),
      ...(parsed.platforms !== undefined ? { platforms: parsed.platforms } : {}),
      ...(parsed.meta !== undefined ? { meta: parsed.meta } : {}),
    },
    candidate,
    deps.assets,
    deps.entries
  );
  if (!confirmed.ok) return { status: 'invalid', ok: false, output: confirmed.error };

  const { declaration } = confirmed;
  const original = await readFile(deps.registryFile, 'utf8');
  const appended = appendDeclaration(original, declaration.yaml);
  if (!appended.ok) return { status: 'invalid', ok: false, output: appended.error, truthId: declaration.id };

  const stamp = Date.now();
  const backup = `${deps.registryFile}.forge-bak-${stamp}`;
  await copyFile(deps.registryFile, backup);
  await writeFile(deps.registryFile, appended.text, 'utf8');

  const ok = await (deps.verify ?? ((_text: string, id: string) => defaultVerify(deps.registryFile, id)))(appended.text, declaration.id);
  if (!ok) {
    // 校验失败：回滚到写入前的原文件，不留半成品声明
    await writeFile(deps.registryFile, original, 'utf8');
    return { status: 'failed', ok: false, output: `写入后校验失败（truthId 未落地）：${declaration.id}，已回滚 registry 文件`, truthId: declaration.id };
  }
  return {
    status: 'ok',
    ok: true,
    output: `已收编 ${candidate.key} → truthId=${declaration.id}（追加到 ${deps.registryFile}，备份 ${backup.split('/').pop()}）`,
    truthId: declaration.id,
  };
}
