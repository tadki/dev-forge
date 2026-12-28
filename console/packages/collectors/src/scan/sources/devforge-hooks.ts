import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PLATFORM_IDS, type Asset, type Diagnostic, type Relation } from '@forge/schema';
import { propagateStringSets } from '../../core/derive.js';
import { join } from 'node:path';
import { humanizeWhen, listDir, readJson, readText, sha256 } from '../../core/util.js';
import { asset, type CollectContext, type Collector } from '../../core/types.js';

const execFileAsync = promisify(execFile);

async function verifyRegistration(ctx: CollectContext, manifestPath: string, engineDir: string) {
  const settingsPath = join(ctx.paths.claude, 'settings.json');
  const scriptPath = join(ctx.paths.devforge, 'bootstrap', 'registry-patch.js');
  const paths = { settingsPath, manifestPath, engineDir, scriptPath };
  try {
    const { stdout } = await execFileAsync('node', [scriptPath, 'verify', '--settings', settingsPath, '--manifest', manifestPath, '--global-hooks', engineDir, '--json'], { timeout: 5000 });
    return { ...JSON.parse(stdout), ...paths };
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    if (stdout) {
      try { return { ...JSON.parse(stdout), ...paths }; } catch { /* report invalid output */ }
    }
    const message = String(error);
    ctx.diagnostics.push({ level: 'warn', message: `[devforge-hooks] verify 失败：${message}`, path: settingsPath });
    return { ok: false, missing: [], stale: [], error: message, ...paths };
  }
}

interface RuleDef {
  name: string;
  on?: { in?: string[]; except?: string[] };
  agents?: { include?: string[]; except?: string[] };
  one_shot?: boolean | { ids?: string[] } | { id?: string };
  enabled?: boolean;
  when?: unknown;
  action?: Array<{ op: string; message?: string; path?: string }>;
  owner?: string;
  blocking?: boolean;
  version_note?: string;
  description?: string;
  harness?: string[];
}

function oneShotSummary(os: RuleDef['one_shot']): string {
  if (!os) return '—';
  if (os === true) return 'run 一次';
  const ids = 'ids' in os ? os.ids : 'id' in os ? [os.id] : [];
  return (ids ?? []).join(' × ') || '一次';
}

function actionSummary(actions: RuleDef['action']): string {
  if (!actions?.length) return '—';
  const labels: Record<string, string> = { deny: 'DENY', context: 'CONTEXT', run_script: 'SCRIPT' };
  return actions.map((a) => labels[a.op] ?? a.op.toUpperCase()).join('+');
}

const WHEN_COMBINATORS = new Set(['all', 'any', 'not']);

/** 规则 harness 声明 → 平台 id（未知 harness 过滤并 warn 诊断；平台枚举受 schema 约束） */
function harnessPlatforms(harness: string[] | undefined, diagnostics: Diagnostic[]): string[] {
  const hs = harness?.length ? harness : ['claude-code'];
  const isKnown = (h: string): boolean => (PLATFORM_IDS as readonly string[]).includes(h);
  const unknown = hs.filter((h) => !isKnown(h));
  if (unknown.length > 0) {
    diagnostics.push({
      level: 'warn',
      message: `[devforge-hooks] 未知平台 harness 值：${[...new Set(unknown)].join(', ')}（已过滤）`,
    });
  }
  return hs.filter((h): h is (typeof PLATFORM_IDS)[number] => isKnown(h));
}

function collectWhenSourceOps(node: unknown, acc: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  const n = node as Record<string, unknown>;
  if (typeof n.op === 'string' && !WHEN_COMBINATORS.has(n.op)) acc.add(n.op);
  if (Array.isArray(n.args)) for (const a of n.args) collectWhenSourceOps(a, acc);
  if (n.arg && typeof n.arg === 'object') collectWhenSourceOps(n.arg, acc);
}

function whenKindOf(rule: RuleDef): 'none' | 'payload' | 'ops' | 'mixed' {
  if (!rule.when) return 'none';
  const ops = new Set<string>();
  collectWhenSourceOps(rule.when, ops);
  const hasPayload = ops.has('payload');
  const hasOps = [...ops].some((o) => o !== 'payload');
  if (hasPayload && hasOps) return 'mixed';
  return hasPayload ? 'payload' : 'ops';
}

/** 提取 when op 树中的 repo 门控（RIPPLE：repos.json 注册表作用域），无则 undefined */
export function repoGatingOf(when: unknown): { in?: string[]; registered?: boolean } | undefined {
  if (!when || typeof when !== 'object') return undefined;
  const n = when as Record<string, unknown>;
  if (n.op === 'repo') {
    return {
      in: Array.isArray(n.in) ? n.in.filter((x): x is string => typeof x === 'string') : undefined,
      registered: n.registered === true || undefined,
    };
  }
  if (Array.isArray(n.args)) {
    for (const a of n.args) {
      const hit = repoGatingOf(a);
      if (hit) return hit;
    }
  }
  if (n.arg && typeof n.arg === 'object') return repoGatingOf(n.arg);
  return undefined;
}

export const devforgeHooksCollector: Collector = {
  name: 'devforge-hooks',
  mode: 'watch',
  watchPaths: (ctx) => [join(ctx.paths.assetRoot, 'hooks'), join(ctx.paths.devforge, 'packages', 'engine')],
  async collect(ctx: CollectContext) {
    const assets: Asset[] = [];
    const relations: Relation[] = [];
    // 拆库终态：规则/脚本内容在资产库 <assetRoot>/hooks；机制（state/引擎）在 <devforge>/packages/engine
    const hooksDir = join(ctx.paths.assetRoot, 'hooks');
    const rulesDir = hooksDir;
    const engineDir = ctx.config.hooksEngineDir ?? join(ctx.paths.devforge, 'packages', 'engine');
    const unified = join(engineDir, 'unified');

    // 注册清单 manifest
    const manifestPath = join(ctx.paths.devforge, 'bootstrap', 'hooks-registration.json');
    const manifest = await readJson<Record<string, unknown>>(manifestPath);
    if (manifest) {
      const registrationVerify = await verifyRegistration(ctx, manifestPath, engineDir);
      const stateCount = (await listDir(join(unified, 'state'))).length;
      assets.push(
        asset({
          id: 'custom:devforge-hook-manifest',
          kind: 'custom',
          name: 'dev-forge 注册清单（hooks-registration.json）',
          summary: `${(manifest.hook_points as string[] | undefined)?.length ?? 9} 挂载点 · alias ${String(manifest.alias ?? '')} · one-shot 哨兵 ${stateCount}`,
          attach: { level: 'user' },
          enforcement: 'enforced',
          // 自研面工件（非平台对象，钩子页展示）；归属声明由 registry.d 决定
          platforms: [],
          source: { collector: 'devforge-hooks', path: join(ctx.paths.devforge, 'bootstrap', 'hooks-registration.json'), sha256: sha256(JSON.stringify(manifest)) },
          payload: { ...manifest, stateSentinels: stateCount },
          tags: ['devforge', 'manifest'],
        })
      );
      // verify 结果是独立观测记录（ADR-0011）：挂 manifest payload 会进真源库（manifest 被 devforge-core
      // 认领），verify 翻转即持久 store-drift 噪声；未声明记录不进库，漂移只走 hook-registration-drift 条目
      assets.push(
        asset({
          id: 'custom:devforge-hook-registration-verify',
          kind: 'custom',
          name: 'Hooks 注册核验（registry-patch verify）',
          summary: registrationVerify.ok ? 'verify OK' : `verify 失败 · missing ${(registrationVerify.missing ?? []).length} · stale ${(registrationVerify.stale ?? []).length}`,
          attach: { level: 'user' },
          enforcement: 'derived',
          platforms: [],
          source: { collector: 'devforge-hooks', path: registrationVerify.settingsPath },
          payload: { registrationVerify },
          tags: ['devforge', 'verify'],
        })
      );
    }

    // 规则：rules-v2.json + rules.d/*.json
    const ruleFiles = [join(rulesDir, 'rules-v2.json'), ...(await listDir(join(rulesDir, 'rules.d'))).map((f) => join(rulesDir, 'rules.d', f))];
    // 使用方分析（采集侧算好，payload.usage 供 UI 展示）：run_script 路径 basename → 挂载规则
    const mountedBy = new Map<string, Set<string>>();
    for (const file of ruleFiles) {
      const doc = await readJson<{ rules?: RuleDef[]; description?: string }>(file);
      if (!doc?.rules) continue;
      const isOverlay = file.includes('rules.d');
      const fileDesc = doc.description ?? '';
      for (const rule of doc.rules) {
        const whenHuman = rule.when ? humanizeWhen(rule.when) : '—（无 when，事件即触发）';
        const repoGating = repoGatingOf(rule.when);
        for (const a of rule.action ?? []) {
          if (a.op !== 'run_script') continue;
          const f = a.path?.split('/').pop();
          if (f) {
            if (!mountedBy.has(f)) mountedBy.set(f, new Set());
            mountedBy.get(f)!.add(rule.name);
          }
        }
        assets.push(
          asset({
            id: `hook-rule:${rule.name}`,
            kind: 'hook-rule',
            name: rule.name,
            summary: `${actionSummary(rule.action)} · ${whenHuman}`.slice(0, 140),
            attach: { level: 'user' },
            applies: rule.agents
              ? {
                  agents: { include: rule.agents.include, except: rule.agents.except },
                  origin: 'native',
                }
              : undefined,
            enforcement: 'enforced',
            // 平台 = 规则自身 harness 声明（hook-script 的平台不自行声明，由使用链继承——见 derive.ts）
            platforms: harnessPlatforms(rule.harness, ctx.diagnostics),
            enabled: rule.enabled !== false,
            owner: rule.owner,
            source: { collector: 'devforge-hooks', path: file, locator: `$.rules[?(@.name=="${rule.name}")]`, sha256: undefined },
            payload: {
              harness: rule.harness ?? ['claude-code'],
              whenKind: whenKindOf(rule),
              on: rule.on?.in ?? rule.on?.except ?? [],
              onExcept: rule.on?.except,
              agents: rule.agents,
              repoGating,
              oneShot: oneShotSummary(rule.one_shot),
              whenHuman,
              when: rule.when,
              actions: rule.action?.map((a) => ({ op: a.op, message: (a.message ?? '').slice(0, 300), path: a.path?.split('/').pop() })) ?? [],
              blocking: rule.blocking,
              versionNote: rule.version_note?.slice(0, 400),
              fileDeclaredScope: fileDesc.slice(0, 400),
              overlay: isOverlay,
            },
            tags: [
              ...(rule.action?.some((a) => a.op === 'deny') ? ['blocking'] : []),
              ...(rule.agents?.include ?? []).map((a) => `agent:${a}`),
              ...(repoGating?.in ?? []).map((r) => `repo:${r}`),
              'devforge',
            ],
          })
        );
      }
    }

    // 挂载脚本
    const scriptsDir = join(rulesDir, 'scripts');
    for (const f of (await listDir(scriptsDir))) {
      if (!f.endsWith('.sh')) continue;
      const p = join(scriptsDir, f);
      const md = (await readText(p)) ?? '';
      const purpose = md.split('\n').find((l) => l.startsWith('# ') && !l.includes('!/'))?.replace(/^#\s*/, '') ?? '';
      assets.push(
        asset({
          id: `hook-script:${f}`,
          kind: 'hook-script',
          name: f,
          summary: purpose.slice(0, 100),
          attach: { level: 'user' },
          enforcement: 'enforced',
          // 平台不自行设置：由使用链继承（derive 框架，见使用方回填）
          platforms: [],
          source: { collector: 'devforge-hooks', path: p, sha256: sha256(md) },
          payload: { lines: md.split('\n').length, purpose, content: md },
          tags: ['devforge', 'script'],
        })
      );
    }

    // 入口层脚本（hook-wrapper / dispatcher / unified-hook，claude-hooks 根目录）是基础设施，
    // 不进 hook-script 扫描（Owner 2026-11-18）；业务挂载脚本只认 scripts/ 与 scripts/lib/

    // lib 脚本
    const libDir = join(scriptsDir, 'lib');
    for (const f of (await listDir(libDir)).filter((x) => x.endsWith('.sh'))) {
      assets.push(
        asset({
          id: `hook-script:lib-${f}`,
          kind: 'hook-script',
          name: `lib/${f}`,
          summary: '共用库（被 scripts 引用）',
          attach: { level: 'user' },
          enforcement: 'derived',
          // dev-forge 工具链内部文件：归属由 registry.d 声明（devforge-hooks-engine → claude-code+multica）
          platforms: [],
          source: { collector: 'devforge-hooks', path: join(libDir, f) },
          payload: {},
          tags: ['devforge', 'lib'],
        })
      );
    }

        // 使用方回填 + 平台继承（derive 框架）：
    //   - mountedBy  = 规则 run_script 直接挂载（边：规则 → 脚本）
    //   - referencedBy = 其他脚本正文包含其文件名（边：引用脚本 → 被引用脚本；lib 的间接依据）
    //   - 平台不自行声明：seeds = 挂载规则的 harness 平台，沿引用者→被引用者做不动点闭包，
    //     多来源取并集（共用脚本的执行面 = 所有使用方的运行时并集）
    const scriptAssets = assets.filter((a) => a.kind === 'hook-script');
    const rulePlatforms = new Map<string, string[]>();
    for (const a of assets.filter((x) => x.kind === 'hook-rule')) rulePlatforms.set(a.name, a.platforms);
    const usageOf = new Map<string, { mountedBy: string[]; referencedBy: string[] }>();
    for (const target of scriptAssets) {
      const variants = [target.name, target.name.startsWith('lib-') ? `lib/${target.name.slice(4)}` : target.name];
      const referencedBy = scriptAssets
        .filter((o) => o !== target)
        .filter((o) => {
          const c = (o.payload as { content?: string }).content ?? '';
          return variants.some((v) => c.includes(v));
        })
        .map((o) => o.name);
      const mount = new Set<string>(mountedBy.get(target.name) ?? []);
      for (const v of variants) for (const n of mountedBy.get(v) ?? []) mount.add(n);
      usageOf.set(target.name, { mountedBy: [...mount], referencedBy: [...new Set(referencedBy)] });
    }
    const derived = propagateStringSets({
      nodes: scriptAssets.map((a) => a.name),
      seeds: (id) => {
        const out: string[] = [];
        for (const rn of usageOf.get(id)?.mountedBy ?? []) out.push(...(rulePlatforms.get(rn) ?? []));
        return out;
      },
      referrers: (id) => usageOf.get(id)?.referencedBy ?? [],
    });
    for (const target of scriptAssets) {
      const platforms = [...(derived.get(target.name) ?? [])].sort();
      target.platforms = platforms;
      (target.payload as Record<string, unknown>).usage = { ...usageOf.get(target.name)!, platforms };
    }

    return { assets, relations, diagnostics: ctx.diagnostics };
  },
};
