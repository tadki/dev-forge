// 平台适配器（Owner 2026-12-18 契约 docs/refactor/module-contracts.md）：
// 每个平台一个入口（read 通道 = 采集器 / write 通道 = planWrite → WriteStep[]），声明仍在 platforms.d YAML + DEFAULT_PLATFORMS。
// adapter 只管：读回现状（委托采集器）+ 规划/执行写通道（热点共用 planWrite/planFileWrite，逐字取 YAML 声明）；
// 不做对比、仲裁、归属判定（归属由资产自声明 platforms + overlay 盖戳）。
// 新平台：PLATFORM_IDS / DEFAULT_PLATFORMS / YAML 锁步 + 本文件注册一个 PlatformAdapter。
import type { Asset, Collection } from '@forge/schema';
import type { CollectContext } from '../core/types.js';
import { claudeGlobalCollector } from './claude-code/claude-global.js';
import { claudeProjectsCollector } from './claude-code/claude-projects.js';
import { multicaCollector } from './multica/multica.js';
import { planFileWrite, planWrite } from './plan.js';
import { type PlatformDef } from './contract.js';

/** 可执行写步骤（不依赖 scan/reconcile.ts，避免 contract ← adapter ← reconcile 循环） */
export type AdapterWriteStep =
  | {
      type: 'file-write';
      path: string;
      contentFrom: AdapterContentRef;
      preserveMulticaPrefix?: boolean;
    }
  | { type: 'command'; cmd: string[]; note: string; contentFrom?: AdapterContentRef };

/** 内容来源：从当前 state 资产 payload（默认）或库内副本（from:'store'）取 */
export interface AdapterContentRef {
  assetId: string;
  field: 'content' | 'instructions' | 'materialized-body';
  agent?: string;
  from?: 'state' | 'store';
}

/** 一个平台的写计划：通道类型 + 可执行性 + 说明 + 步骤（纯规划，不执行） */
export interface WritePlan {
  type: 'file-write' | 'command' | 'none';
  executable: boolean;
  /** 展示标签（无通道/不可执行时带原因） */
  label: string;
  note?: string;
  steps: AdapterWriteStep[];
}

export interface PlatformAdapter {
  id: string;
  /** 读通道：委托本平台采集器，产出 assets（只读 + capture 钩子） */
  read(ctx: CollectContext): Promise<Omit<Collection, 'collector' | 'collectedAt'>>;
  /**
   * 写通道规划（以来源为准物化到本平台）：取该平台 kind 的 write 声明（file-write / command / none）。
   * contentFrom 由内容方给出（对账 push 用 from:'store'，技能编辑用 from:'state'）；field 缺省时 defaultContentField(kind)。
   */
  planWrite(asset: Asset, opts?: PlanWriteOpts): WritePlan | undefined;
  /** 附带文件写通道（非本体，{filePath} = 技能内相对路径）：取 kinds[kind].fileWrite 声明 */
  planFileWrite(asset: Asset, filePath: string, opts?: PlanWriteOpts): WritePlan | undefined;
}

export interface PlanWriteOpts {
  /** 默认 contentFrom 的同源标记（如 'store'：以库为准物化）；显式 contentFrom 存在时忽略 */
  contentFromState?: 'store';
  /** 资产无可用 platformId 时的 advice 模板；`${ARGV}` 替换为 {platformId} 保留原样的命令模板 */
  missingPlatformIdNote?: string;
  platforms?: PlatformDef[];
  contentFrom?: AdapterContentRef;
  /** command 步骤 note（缺省用平台 label + 写通道） */
  note?: string;
}

export interface WriteChannelTarget {
  /** 平台 id；无平台归属时 '—' */
  platform: string;
  type: 'file-write' | 'command' | 'none';
  executable: boolean;
  label: string;
  note?: string;
  /** file-write：目标绝对路径（资产来源路径或技能目录派生路径） */
  path?: string;
  /** command：argv[0] 与参数模板（{content} 由执行端替换） */
  argv?: string[];
}

/** 供调用方组装 AssetContentSyncTarget：WritePlan → 通道描述（file/command/none） */
export function planToChannelTarget(plan: WritePlan, platform: string): WriteChannelTarget {
  const step = plan.steps[0];
  if (plan.type === 'command' && step?.type === 'command') {
    return { platform, type: 'command', executable: plan.executable, label: plan.label, note: plan.note, argv: step.cmd };
  }
  if (plan.type === 'file-write' && step?.type === 'file-write') {
    return { platform, type: 'file-write', executable: plan.executable, label: plan.label, note: plan.note, path: step.path };
  }
  return { platform, type: 'none', executable: false, label: plan.label, note: plan.note };
}

const multicaAdapter: PlatformAdapter = {
  id: 'multica',
  read: (ctx) => multicaCollector.collect(ctx),
  planWrite: (asset, opts) => planWrite(asset, opts),
  planFileWrite: (asset, file, opts) => planFileWrite(asset, file, opts),
};

const claudeCodeAdapter: PlatformAdapter = {
  id: 'claude-code',
  /** 读通道 = 两个文件采集器合并（全局配置域 + 项目注册路径） */
  async read(ctx) {
    const [global, projects] = await Promise.all([claudeGlobalCollector.collect(ctx), claudeProjectsCollector.collect(ctx)]);
    return {
      assets: [...global.assets, ...projects.assets],
      relations: [...global.relations, ...projects.relations],
      diagnostics: [...global.diagnostics, ...projects.diagnostics],
    };
  },
  planWrite: (asset, opts) => planWrite(asset, opts),
  planFileWrite: (asset, file, opts) => planFileWrite(asset, file, opts),
};

/** 声明未落地时的手动应用建议：以资产在该平台 kinds[kind].write 声明为准（advice 来自 YAML，不写死平台命令） */
export function manualApplyNote(platform: string, example: Asset | undefined, platforms: PlatformDef[]): string {
  if (example?.kind === 'instruction') {
    const plan = planWrite(example, { platforms });
    if (plan?.type === 'none' && plan.note) return plan.note.replace('<资产路径>', example.source.path);
  }
  return `无通用自动应用路径：请按资产类型手动在 ${platform} 上应用（或从声明中移除该平台）`;
}

/** 注册表序与 DEFAULT_PLATFORMS 一致（锁步测试逐项比对） */
const ADAPTERS: PlatformAdapter[] = [claudeCodeAdapter, multicaAdapter];

/** 静态注册表：平台 id → 适配器（未注册 = undefined） */
export function getAdapter(id: string): PlatformAdapter | undefined {
  return ADAPTERS.find((a) => a.id === id);
}

/** 全部已注册适配器（锁步测试用：须与 DEFAULT_PLATFORMS 一一对应） */
export function registeredAdapters(): PlatformAdapter[] {
  return ADAPTERS;
}
