import { join } from 'node:path';
import type { Asset, Collection, Diagnostic } from '@forge/schema';
import type { ConsoleConfig } from './config.js';

export type CollectorMode = 'watch' | 'interval' | 'on-request';

export interface CollectContext {
  config: ConsoleConfig;
  paths: {
    home: string;
    devforge: string;
    /** 资产库检出根（拆库口子，Owner 2026-12-16）：资产类别目录（hooks/autopilots/adapters/...）所在仓；未拆库时 = devforge */
    assetRoot: string;
    claude: string;
    multicaWorkspaces: string;
    /** 投影物化根（类 2 投影区）；缺省 ~/.local/share/dev-forge/projections */
    projectionsRoot: string;
    /** 资产版本树根（@forge/versioning）；缺省 ~/.local/share/dev-forge/versioning */
    versioningRoot: string;
    /** forge ref 注册表路径；缺省 <devforge>/forge-registry.json */
    forgeRegistry: string;
  };
  now: Date;
  /** 只读探测外部命令（multica CLI 等）— 测试时可注入假实现 */
  exec: (cmd: string, args: string[], timeoutMs: number) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  /** 类 1 影子采集（devforge-shadow）用：上一轮采集的平台落点资产（缺省 = 空集） */
  shadowAssets?: () => Asset[];
  diagnostics: Diagnostic[];
}

export interface Collector {
  name: string;
  mode: CollectorMode;
  /** interval 模式的刷新间隔 */
  intervalMs?: number;
  /** watch 模式：值得监听的路径 */
  watchPaths?: (ctx: CollectContext) => string[];
  collect(ctx: CollectContext): Promise<Omit<Collection, 'collector' | 'collectedAt'>>;
}

export function makeContext(
  config: ConsoleConfig,
  overrides?: Partial<Pick<CollectContext, 'exec' | 'now'>>
): CollectContext {
  return {
    config,
    paths: {
      home: config.home,
      devforge: config.devforge,
      assetRoot: config.assetRoot ?? config.devforge,
      claude: `${config.home}/.claude`,
      multicaWorkspaces: `${config.home}/multica_workspaces`,
      projectionsRoot: config.projectionsRoot ?? join(config.home, '.local', 'share', 'dev-forge', 'projections'),
      versioningRoot: config.versioningRoot ?? join(config.home, '.local', 'share', 'dev-forge', 'versioning'),
      forgeRegistry: config.forgeRegistry ?? join(config.devforge, 'forge-registry.json'),
    },
    now: overrides?.now ?? new Date(),
    exec:
      overrides?.exec ??
      (async (cmd, args, timeoutMs) => {
        const { execCapture } = await import('./util.js');
        return execCapture(cmd, args, timeoutMs);
      }),
    diagnostics: [],
  };
}

/**
 * 机械豁免源（platform=none，不归属任何平台）——「跳过逻辑」的唯一出处（Owner 2026-11-18 模块化）：
 * 采集器对无平台归属语义的产物一律经此构造，不得手写 platform:'none' 字面量；
 * 账本（registry.d）声明 platforms 可在 overlay 解除豁免（声明带 sha256 指纹核对后才盖）。
 */
export function exemptSource(
  collector: string,
  path: string,
  extra?: { sha256?: string; locator?: string; mtime?: string }
): Asset['source'] {
  return { collector, path, platform: 'none', ...extra };
}

export function asset(partial: {
  id: string;
  kind: Asset['kind'];
  name: string;
  source: Asset['source'];
  summary?: string;
  attach: Asset['attach'];
  applies?: Asset['applies'];
  enforcement?: Asset['enforcement'];
  /** 平台归属声明（Owner 2026-11-11）：必填——平台页归桶以声明为准，采集路径不参与归属。
   *  [] = 显式不归属任何平台（落未适配桶），不设静默默认。 */
  platforms: string[];
  provenance?: Asset['provenance'];
  tags?: string[];
  enabled?: boolean;
  owner?: string;
  payload?: Record<string, unknown>;
}): Asset {
  return {
    id: partial.id,
    kind: partial.kind,
    name: partial.name,
    summary: partial.summary ?? '',
    attach: partial.attach,
    applies: partial.applies,
    enforcement: partial.enforcement ?? 'derived',
    platforms: partial.platforms,
    provenance: partial.provenance ?? 'first-party',
    tags: partial.tags ?? [],
    enabled: partial.enabled ?? true,
    owner: partial.owner,
    source: partial.source,
    payload: partial.payload ?? {},
  };
}
