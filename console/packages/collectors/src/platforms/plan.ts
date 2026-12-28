// 平台写通道规划（热点共用，契约 docs/refactor/module-contracts.md）：通道声明 = platforms.d YAML（PlatformDef），
// 本文件只负责把声明 + 资产 → WritePlan（file-write / command / none），不执行、不做对比。
import type { Asset } from '@forge/schema';
import type { AdapterContentRef, PlanWriteOpts, WritePlan } from './adapter.js';
import {
  DEFAULT_PLATFORMS,
  resolvePlatform,
  resolveWriteChannel,
  type PlatformDef,
  type PlatformKindDef,
  type PlatformWrite,
} from './contract.js';

/** 资产 kind → 默认同步内容字段（不可映射 = undefined） */
export function defaultContentField(kind: string): AdapterContentRef['field'] | undefined {
  if (kind === 'agent') return 'instructions';
  // autopilot-registration：可更新正文是 payload.description（`multica autopilot update --description`），
  // ContentRef.field 约定为 'content' 槽位，executors.resolveContent 按 kind 映射到 description
  if (kind === 'instruction' || kind === 'skill' || kind === 'autopilot-registration') return 'content';
  return undefined;
}

/** command 模板替换：{platformId} → 解析值（缺失保留占位）、{filePath}；{content} 原样留给执行端 */
function substituteCmdTemplate(cmd: string[], platformId: string | undefined, filePath?: string): string[] {
  return cmd.map((arg) => {
    if (arg === '{platformId}') return platformId ?? '{platformId}';
    if (arg === '{filePath}' && filePath !== undefined) return filePath;
    return arg;
  });
}

function commandStep(
  platform: PlatformDef,
  cmd: string[],
  contentFrom: AdapterContentRef | undefined,
  note: string | undefined
): WritePlan['steps'][number] {
  return {
    type: 'command',
    cmd,
    note: note ?? `${platform.label ?? platform.id} 写通道`,
    ...(contentFrom ? { contentFrom } : {}),
  };
}

function deploymentPlatformId(asset: Asset): string | undefined {
  return ((asset.payload as { deployments?: Array<{ platformId?: string }> }).deployments ?? []).find((d) => d.platformId)?.platformId;
}

/** 内容来源：调用方显式 contentFrom 优先；否则按资产 kind 默认字段 + 同源标记（脚本型文件资产可用 payload.content） */
function contentRefFor(asset: Asset, opts: PlanWriteOpts): AdapterContentRef | undefined {
  if (opts.contentFrom) return opts.contentFrom;
  const from = opts.contentFromState;
  const field = defaultContentField(asset.kind);
  if (field) return { assetId: asset.id, field, ...(from ? { from } : {}) };
  const content = (asset.payload as { content?: unknown }).content;
  if ((asset.kind === 'autopilot-script' || asset.kind === 'hook-script' || asset.kind === 'adapter') && typeof content === 'string') {
    return { assetId: asset.id, field: 'content', ...(from ? { from } : {}) };
  }
  return undefined;
}

/** 共享 planWrite：资产所属平台 + kinds[kind].write 声明 → WritePlan（判定等价原 resolveWriteChannel） */
export function planWrite(asset: Asset, opts: PlanWriteOpts = {}): WritePlan | undefined {
  const resolved = resolveWriteChannel(asset, opts.platforms ?? DEFAULT_PLATFORMS);
  if (!resolved) return undefined;
  const { write, platform, platformId } = resolved;
  if (write.type === 'file-write') {
    const ok = asset.source.path.startsWith('/');
    if (!ok) {
      return { type: 'file-write', executable: false, label: `覆盖 ${asset.source.path}`, note: '来源路径不是本地绝对路径，无安全写入通道', steps: [] };
    }
    return {
      type: 'file-write',
      executable: true,
      label: `覆盖 ${asset.source.path}`,
      steps: [{ type: 'file-write', path: asset.source.path, contentFrom: contentRefFor(asset, opts)! }],
    };
  }
  if (write.type === 'command') {
    const cmd = substituteCmdTemplate(write.cmd, platformId);
    return {
      type: 'command',
      executable: true,
      label: `执行 ${platform.id} 更新命令`,
      steps: [commandStep(platform, cmd, contentRefFor(asset, opts), opts.note)],
    };
  }
  return { type: 'none', executable: false, label: `物化到 ${platform.id}`, note: write.advice, steps: [] };
}

/** 共享 planFileWrite：附带文件（技能内相对路径）写通道 = kinds[kind].fileWrite 声明 */
export function planFileWrite(asset: Asset, filePath: string, opts: PlanWriteOpts = {}): WritePlan | undefined {
  const platforms = opts.platforms ?? DEFAULT_PLATFORMS;
  const platform = resolvePlatform(asset, platforms);
  if (!platform) return undefined;
  const kindDef: PlatformKindDef | undefined = platform.kinds?.[asset.kind];
  const fw = kindDef?.fileWrite;
  if (fw?.type === 'command') return commandFilePlan(platform, fw, asset, filePath, opts);
  if (fw && fw.type !== 'file-write') {
    return { type: 'none', executable: false, label: `物化 ${filePath}`, note: fw.advice, steps: [] };
  }
  return fileDerivedPlan(asset, filePath);
}

function commandFilePlan(
  platform: PlatformDef,
  fw: Extract<PlatformWrite, { type: 'command' }>,
  asset: Asset,
  filePath: string,
  opts: PlanWriteOpts
): WritePlan {
  const from = fw.platformIdFrom ?? 'self';
  const platformId = from === 'deployment' ? deploymentPlatformId(asset) : (asset.payload as { platformId?: string }).platformId;
  const cmd = substituteCmdTemplate(fw.cmd, platformId, filePath);
  const label = `执行 ${platform.id} 文件更新命令 ${cmd[0]} ${cmd.slice(1).join(' ')}`;
  if (!platformId) {
    const placeholderCmd = substituteCmdTemplate(fw.cmd, undefined, filePath);
    const note = (opts.missingPlatformIdNote ?? '未找到 platformId，需手动执行').replaceAll('${ARGV}', placeholderCmd.join(' '));
    return { type: 'command', executable: false, label, note, steps: [] };
  }
  return {
    type: 'command',
    executable: true,
    label,
    steps: [commandStep(platform, cmd, opts.contentFrom, opts.note)],
  };
}

/** file-write 平台的附带文件路径 = dirname(本体路径)/{filePath}，须落在本体所在目录内 */
function fileDerivedPlan(asset: Asset, filePath: string): WritePlan {
  const idx = asset.source.path.lastIndexOf('/');
  const dir = idx > 0 ? asset.source.path.slice(0, idx) : '';
  const target = `${dir}/${filePath}`;
  const ok = dir !== '' && target.startsWith(`${dir}/`);
  const ref = contentRefFor(asset, {});
  return {
    type: 'file-write',
    executable: ok,
    label: `写本地文件 ${target}`,
    ...(ok ? {} : { note: '目标路径越出技能目录或本体不是本地绝对路径' }),
    steps: ok && ref ? [{ type: 'file-write', path: target, contentFrom: ref }] : [],
  };
}
