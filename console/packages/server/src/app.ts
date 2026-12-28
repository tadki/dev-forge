import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { forgeEnvelope, forgeHistory, forgeHistoryContent, forgeVersions, loadRegistry, resolveForgeRef } from './forge-refs.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Asset } from '@forge/schema';
import type { PlatformDef, ReconcileReport, RegistryEntry, RegistryState, WorkspaceDef } from '@forge/collectors';
import { buildPlatformsView, contentFingerprint, isTruthKind, refsOfAsset, resolveEffective, resolveRef } from '@forge/collectors';
import type { StoreRecord } from '@forge/collectors';
import { validateCollection } from '@forge/schema';
import { checkAuth } from './auth.js';
import { serveStatic } from './static.js';
import { executeDeclare, type DeclareInput } from './declare-action.js';
import { isDeclared } from './declared.js';
import type { MigrateOpInput, MigrateResult } from './migrate-action.js';
import {
  listVersioningAssets,
  versioningAssetOverview,
  versioningSyncTruth,
  versioningMaterialize,
  versioningCapture,
  versioningReplay,
  versioningAdoptTruth,
  versioningDeletePointer,
  versioningFileAtRev,
  type VersioningEnv,
} from './versioning-action.js';
import { CONTENT_MAX_CHARS } from './asset-content-action.js';
import type { SSEBus } from './sse.js';

export interface AppDeps {
  getState: () => RegistryState;
  token: string | null;
  sse: SSEBus;
  staticDir?: string;
  pushAssets: (assets: Asset[], collector: string) => void;
  /** workspace 注册表（console.config.yaml 权威，getter 以支持配置热重载）；项目页层级与顶栏过滤的数据源 */
  workspaces: () => WorkspaceDef[];
  /** 服务启停（只允许已声明（registry.d 盖 declared）· user 级单元）；注入以便测试/dry-run */
  serviceAction: (unit: string, action: 'start' | 'stop' | 'restart') => Promise<{ ok: boolean; output: string }>;
  /** 平台对账报告（collectNow 已计算；缺失时调用端按当前 state 重算） */
  getReconcileReport: () => ReconcileReport;
  /** 平台适配声明（engine 每轮采集从 platforms.d 加载；缺失回退 DEFAULT_PLATFORMS） */
  platforms: () => PlatformDef[];
  /** registry.d 条目（engine 每轮采集加载，含 match；平台页带出盖章条目的 platforms 声明） */
  registryEntries: () => RegistryEntry[];
  /** 对账动作执行（服务端重算 item 并按 actionId 取步骤；gone=对账项已变化；failed=业务拒绝/中断，仍 200） */
  reconcileAction: (key: string, actionId: string) => Promise<{ status: 'ok' | 'invalid' | 'gone' | 'failed'; ok: boolean; output: string }>;
  /** 技能编辑保存并同步（内容来自编辑器，路径/命令由服务端从 state+platforms.d 推导；file=附带文件相对路径；failed=部分执行后中断，仍 200） */
  saveAssetContent: (assetId: string, content: string, file?: string) => Promise<{ status: 'ok' | 'invalid' | 'failed'; ok: boolean; output: string }>;
  /** 钩子规则启停（写回 rules JSON，引擎每次事件从磁盘现读 → 写回即热生效；快照刷新由实现方负责） */
  toggleHookRule: (name: string, enabled: boolean) => Promise<{ status: 'ok' | 'invalid'; ok: boolean; output: string }>;
  /** first-party store 真源记录（内容型自建资产展示的唯一真源；id → record） */
  storeRecords: () => Map<string, StoreRecord>;
  /** 投影映射线（真源 ↔ 投影坐标） */
  projectionLinks: () => Array<{ truthId: string; ref: string; status: string; linkedBy: string; linkedAt: string }>;
  /** forge 统一取用接口的路径依赖（devforgeRoot/home；来自 console.config） */
  forgeDeps: () => { devforgeRoot: string; home: string };
  /** 声明（declare，ADR-0011）的落点 registry.d 文件（默认 <devforge>/console/registry.d/owned.yaml） */
  declareRegistryFile?: () => string;
  /** 资产版本树（@forge/versioning）依赖：未配置时 /api/versioning/* 返回 501 */
  versioningDeps?: () => VersioningEnv;
  /** 迁移引擎（@forge/migrate）动作：未配置时 /api/migrate/* 返回 501 */
  migrateAction?: (input: MigrateOpInput) => Promise<MigrateResult>;
  onAfterAction?: () => void;
}


const SERVICE_ACTIONS = new Set(['start', 'stop', 'restart']);
const SERVICE_OUTPUT_LIMIT = 400;
const SERVICE_OUTPUT_HEAD = 160;

function clipServiceOutput(text: string): string {
  if (text.length <= SERVICE_OUTPUT_LIMIT) return text;
  const tailLength = SERVICE_OUTPUT_LIMIT - SERVICE_OUTPUT_HEAD - 1;
  return `${text.slice(0, SERVICE_OUTPUT_HEAD)}…${text.slice(-tailLength)}`;
}

function json(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(body);
}

/** URI 解码：非法编码（如 %）按客户端错误 400 返回，而不是外层兜底成 500 */
function safeDecode(raw: string): { ok: true; value: string } | { ok: false } {
  try {
    return { ok: true, value: decodeURIComponent(raw) };
  } catch {
    return { ok: false };
  }
}

function liteAsset(a: Asset): Record<string, unknown> {
  const { payload, ...rest } = a;
  const lightPayload: Record<string, unknown> = { ...payload };
  delete lightPayload.content;
  delete lightPayload.events;
  delete lightPayload.samples;
  delete lightPayload.instructions;
  delete lightPayload.files;
  return { ...rest, payload: lightPayload };
}

async function readBody(req: IncomingMessage, limit = 5 * 1024 * 1024): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createHandler(deps: AppDeps) {
  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://local');
    const path = url.pathname;
    try {
      if (path === '/healthz') {
        return json(res, 200, { ok: true, sseClients: deps.sse.clientCount });
      }
      if (!checkAuth(req, deps.token)) {
        return json(res, 401, { error: 'unauthorized', hint: 'Bearer token 或 ?token= 或 forge_token cookie' });
      }

      const state = deps.getState();

      if (path === '/api/workspaces') {
        return json(res, 200, {
          workspaces: deps.workspaces().map((ws) => ({
            id: ws.id,
            name: ws.name,
            projects: (ws.projects ?? []).map((p) => ({ path: p.path, harnesses: p.harnesses ?? [] })),
            residents: ws.residents ?? [],
          })),
        });
      }

      if (path === '/api/events' && req.method === 'GET') {
        deps.sse.subscribe(res);
        return;
      }

      if (path === '/api/overview') {
        const counts: Record<string, number> = {};
        for (const a of state.assets) counts[a.kind] = (counts[a.kind] ?? 0) + 1;
        const report = state.assets.find((a) => a.id === 'custom:toolchain-latest');
        const health = report
          ? {
              status: (report.payload as { health?: string }).health ?? 'UNKNOWN',
              generatedAt: (report.payload as { generatedAt?: string }).generatedAt,
              redlineCount: (report.payload as { redlineCount?: number }).redlineCount ?? 0,
            }
          : { status: 'NO-REPORT', generatedAt: undefined, redlineCount: 0 };
        return json(res, 200, {
          counts,
          total: state.assets.length,
          declaredTotal: state.assets.filter(isDeclared).length,
          health,
          collectors: state.collectorStatus,
          diagnostics: state.diagnostics.slice(-30),
          reconcile: state.reconcile?.summary ?? { missing: 0, undeclared: 0, drift: 0, uncovered: 0, total: 0 },
          lastCollectedAt: state.lastCollectedAt,
        });
      }

      if (path === '/api/reconcile' && req.method === 'GET') {
        return json(res, 200, deps.getReconcileReport());
      }

      if (path === '/api/platforms' && req.method === 'GET') {
        // 库真源叠加（Owner 2026-11-18 模型）：扫描全量发现 → 库记录以第一优先级覆盖同 id 资产；
        // 仅存在于库中（手动注册、不在任何扫描路径）的真源资产同样进契约视图
        const recs = deps.storeRecords();
        const byId = new Map(state.assets.map((a) => [a.id, a] as const));
        for (const [id, rec] of recs) {
          if (isTruthKind(rec.asset.kind)) byId.set(id, rec.asset);
        }
        const view = buildPlatformsView([...byId.values()], deps.platforms(), deps.registryEntries());
        return json(res, 200, {
          ...view,
          generatedAt: new Date().toISOString(),
          diagnostics: state.diagnostics.filter((d) => d.message.startsWith('[platforms]')),
        });
      }

      if (path === '/api/reconcile/actions' && req.method === 'POST') {
        let body: { key?: string; actionId?: string; confirm?: boolean };
        try {
          body = JSON.parse(await readBody(req, 64 * 1024)) as typeof body;
        } catch {
          return json(res, 400, { error: 'invalid json' });
        }
        const key = (body.key ?? '').trim();
        const actionId = (body.actionId ?? '').trim();
        if (!key || !actionId) return json(res, 400, { error: 'key 与 actionId 必填' });
        if (body.confirm !== true) {
          return json(res, 400, { error: '写操作需要显式确认：confirm=true（请在界面确认后再提交）', key });
        }
        const result = await deps.reconcileAction(key, actionId);
        if (result.status === 'gone') {
          return json(res, 409, { error: '对账项已变化（可能已被处理），请刷新后重试', key });
        }
        if (result.status === 'invalid') return json(res, 400, { error: result.output, key, actionId });
        deps.onAfterAction?.();
        return json(res, 200, { ok: result.ok, key, actionId, output: result.output });
      }

      if (path === '/api/assets' && req.method === 'GET') {
        const kind = url.searchParams.get('kind');
        const kindSet = kind ? new Set(kind.split(',').map((k) => k.trim()).filter(Boolean)) : null;
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const declared = url.searchParams.get('declared');
        const workspace = url.searchParams.get('workspace');
        const attachLevel = url.searchParams.get('attach');
        let list = state.assets;
        if (kindSet) list = list.filter((a) => kindSet.has(a.kind));
        if (declared === 'true') list = list.filter(isDeclared);
        if (declared === 'false') list = list.filter((a) => !isDeclared(a));
        if (attachLevel) list = list.filter((a) => a.attach.level === attachLevel);
        if (workspace) {
          list = list.filter(
            (a) => a.applies?.workspaces?.includes(workspace) || a.tags.includes(workspace) || a.attach.ref === workspace
          );
        }
        if (q) {
          list = list.filter((a) =>
            [a.name, a.summary, a.id, a.source.path].join(' ').toLowerCase().includes(q)
          );
        }
        return json(res, 200, { total: list.length, assets: list.slice(0, 400).map(liteAsset) });
      }

      // forge 统一取用接口 HTTP 面（Phase 4，Owner 2026-12-17）：外部经此接触投影
      const forgeMatch = path.match(/^\/api\/forge\/assets\/([^/]+)(?:\/(history|versions|sync|adopt))?$/);
      if (forgeMatch) {
        const ref = decodeURIComponent(forgeMatch[1]);
        const sub = forgeMatch[2] ?? '';
        const fdeps = deps.forgeDeps();
        const reg = loadRegistry(fdeps);
        const resolved = resolveForgeRef(ref, fdeps, reg);
        if (!resolved) return json(res, 404, { error: `unknown forge ref: ${ref}` });
        if (sub === 'versions' && req.method === 'GET') {
          const raw = Number(url.searchParams.get('limit') ?? 30);
          const limit = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 200) : 30;
          return json(res, 200, { ref, versions: forgeVersions(ref, fdeps, limit) });
        }
        if (sub === 'history' && req.method === 'GET') {
          const q = url.searchParams.get('content');
          if (q) {
            const c = forgeHistoryContent(ref, q, fdeps);
            if (c === null) return json(res, 404, { error: `history content not found: ${q}` });
            return json(res, 200, { ref, hash: q, content: c });
          }
          return json(res, 200, { ref, history: forgeHistory(ref, fdeps) });
        }
        if ((sub === 'sync' || sub === 'adopt') && req.method === 'POST') {
          let body: { confirm?: unknown };
          try { body = JSON.parse(await readBody(req)) as typeof body; } catch { return json(res, 400, { error: 'invalid json' }); }
          if (body.confirm !== true) return json(res, 400, { error: '写操作需要显式确认：confirm=true' });
          const r = spawnSync(join(fdeps.devforgeRoot, 'bin', 'forge'), [sub, ref], { encoding: 'utf8', timeout: 60000 });
          return json(res, 200, { ok: r.status === 0, ref, action: sub, output: (r.stdout || '') + (r.stderr || '') });
        }
        if (sub === '' && req.method === 'GET') {
          return json(res, 200, forgeEnvelope(ref, resolved));
        }
        return json(res, 405, { error: 'method not allowed' });
      }

      const contentMatch = path.match(/^\/api\/assets\/(.+)\/content$/);
      if (contentMatch && req.method === 'POST') {
        let body: { content?: unknown; confirm?: unknown; file?: unknown };
        try {
          body = JSON.parse(await readBody(req)) as typeof body;
        } catch {
          return json(res, 400, { error: 'invalid json' });
        }
        if (body.confirm !== true) {
          return json(res, 400, { error: '写操作需要显式确认：confirm=true（请在界面确认后再提交）' });
        }
        if (typeof body.content !== 'string' || body.content.length === 0) {
          return json(res, 400, { error: 'content 必填（非空字符串）' });
        }
        if (body.content.length > CONTENT_MAX_CHARS) {
          return json(res, 400, { error: `content 超过 ${CONTENT_MAX_CHARS} 字符上限（采集会在该上限截断，保存即漂移），请缩减后保存` });
        }
        if (body.file !== undefined && (typeof body.file !== 'string' || body.file.length === 0)) {
          return json(res, 400, { error: 'file 必须是技能内相对路径字符串' });
        }
        const assetId = safeDecode(contentMatch[1]);
        if (!assetId.ok) return json(res, 400, { error: 'assetId 编码非法' });
        const result = await deps.saveAssetContent(assetId.value, body.content, body.file as string | undefined);
        if (result.status === 'invalid') return json(res, 400, { error: result.output, assetId: assetId.value });
        // 走到这里 ok/failed 都已实际执行（failed=部分执行），都触发重采刷新对账视图
        deps.onAfterAction?.();
        return json(res, 200, { ok: result.ok, assetId: assetId.value, output: result.output });
      }

      const assetMatch = path.match(/^\/api\/assets\/(.+)$/);
      if (assetMatch && req.method === 'GET') {
        const decoded = safeDecode(assetMatch[1]);
        if (!decoded.ok) return json(res, 400, { error: 'assetId 编码非法' });
        const id = decoded.value;
        const a = state.assets.find((x) => x.id === id);
        if (!a) return json(res, 404, { error: 'asset not found', id });
        const inbound = state.relations.filter((r) => r.to === id);
        const outbound = state.relations.filter((r) => r.from === id);
        // 真源库优先（Owner 2026-11-18 模型）：内容型自建资产的展示以库记录为唯一真源；
        // 采集快照只提供发现与漂移标记。无库记录（未入库 kind/未盖章）回落采集快照。
        const rec = isTruthKind(a.kind) ? deps.storeRecords().get(id) : undefined;
        const drift = rec ? rec.hash !== contentFingerprint(a) : undefined;
        const projections = deps.projectionLinks().filter((l) => l.truthId === id);
        return json(res, 200, {
          asset: rec ? rec.asset : a,
          relations: { inbound, outbound },
          projections,
          truth: rec
            ? { source: 'store', recordHash: rec.hash.slice(0, 16), drift }
            : { source: 'collected' },
        });
      }

      if (path === '/api/refs' && req.method === 'GET') {
        const byId = new Map(state.assets.map((a) => [a.id, a] as const));
        const index: Array<{ from: string; to: string; pin?: string; status: string }> = [];
        const inboundSets = new Map<string, Set<string>>();
        for (const asset of state.assets) {
          for (const node of refsOfAsset(asset)) {
            if (node.ref === asset.id) continue;
            const { status } = resolveRef(node, byId);
            index.push({ from: asset.id, to: node.ref, ...(node.pin ? { pin: node.pin } : {}), status });
            const set = inboundSets.get(node.ref) ?? new Set<string>();
            set.add(asset.id);
            inboundSets.set(node.ref, set);
          }
        }
        const inbound: Record<string, string[]> = {};
        for (const [id, set] of inboundSets) inbound[id] = [...set].sort();
        return json(res, 200, { index, inbound });
      }

      if (path === '/api/graph') {
        const kindFilter = url.searchParams.get('kind');
        const kindSet = kindFilter ? new Set(kindFilter.split(',').map((k) => k.trim()).filter(Boolean)) : null;
        const nodes = state.assets
          .filter((a) => !kindSet || kindSet.has(a.kind))
          .map((a) => ({ id: a.id, kind: a.kind, name: a.name, attach: a.attach, declared: isDeclared(a) }));
        const ids = new Set(nodes.map((n) => n.id));
        const edges = state.relations.filter((r) => ids.has(r.from) && ids.has(r.to));
        return json(res, 200, { nodes, edges });
      }

      if (path === '/api/effective') {
        const project = url.searchParams.get('project') ?? '';
        const agent = url.searchParams.get('agent') ?? undefined;
        if (!project) return json(res, 400, { error: 'project required' });
        return json(res, 200, resolveEffective(state.assets, state.relations, project, agent || undefined));
      }

      if (path === '/api/services/actions' && req.method === 'POST') {
        let body: { unit?: string; action?: string };
        try {
          body = JSON.parse(await readBody(req, 64 * 1024)) as { unit?: string; action?: string };
        } catch {
          return json(res, 400, { error: 'invalid json' });
        }
        const unit = (body.unit ?? '').trim();
        const action = (body.action ?? '').trim();
        if (!unit || !SERVICE_ACTIONS.has(action)) {
          return json(res, 400, { error: 'unit 与 action(start|stop|restart) 必填' });
        }
        const asset = state.assets.find((a) => a.id === `service:systemd-${unit}` || a.id === `service:${unit}` || a.source.path === `systemd://user/${unit}` || a.source.path === `systemd://system/${unit}`);
        if (!asset) return json(res, 404, { error: 'unit 不在注册表中', unit });
        if (!isDeclared(asset)) {
          return json(res, 403, { error: '未声明服务不做启停（仅限已声明自建）', unit });
        }
        const isRepoSync = asset.id.startsWith('service:repo-sync-');
        const scope = (asset.payload as { scope?: string }).scope;
        if (!isRepoSync && scope !== 'user') {
          return json(res, 403, { error: `system 级单元需要 root（scope=${scope}）`, unit });
        }
        if (!isRepoSync) {
          const okPath = asset.source.path === `systemd://user/${unit}` || asset.source.path.startsWith('systemd://user/');
          if (!okPath) return json(res, 403, { error: '非受管来源', unit });
        }
        const result = await deps.serviceAction(unit, action as 'start' | 'stop' | 'restart');
        deps.onAfterAction?.();
        return json(res, 200, { ok: result.ok, unit, action, output: clipServiceOutput(result.output) });
      }

      if (path === '/api/hooks/rules/toggle' && req.method === 'POST') {
        let body: { name?: unknown; enabled?: unknown };
        try {
          body = JSON.parse(await readBody(req, 16 * 1024)) as typeof body;
        } catch {
          return json(res, 400, { error: 'invalid json' });
        }
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 200 || typeof body.enabled !== 'boolean') {
          return json(res, 400, { error: 'name 必填（≤200 字符）且 enabled 必须为布尔' });
        }
        const result = await deps.toggleHookRule(name, body.enabled);
        if (!result.ok) return json(res, 404, { ok: false, name, error: result.output });
        deps.onAfterAction?.();
        return json(res, 200, { ok: true, name, enabled: body.enabled, output: result.output });
      }

      if (path === '/api/custom/assets' && req.method === 'POST') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: 'invalid json' });
        }
        try {
          const collection = validateCollection(
            typeof parsed === 'object' && parsed && 'collector' in parsed ? parsed : { collector: 'push', collectedAt: new Date().toISOString(), ...(parsed as object) }
          );
          deps.pushAssets(collection.assets, collection.collector);
          return json(res, 201, { accepted: collection.assets.length });
        } catch (e) {
          return json(res, 422, { error: String(e).slice(0, 500) });
        }
      }

      // 迁移引擎（Phase 4 批 6）：plan 只读；apply/rollback 需 confirm（步骤永远服务端生成）
      if (path.startsWith('/api/migrate/') && req.method === 'POST') {
        if (!deps.migrateAction) return json(res, 501, { error: 'migrate 未配置' });
        const op = path.slice('/api/migrate/'.length);
        if (!['plan', 'apply', 'rollback'].includes(op)) return json(res, 404, { error: `unknown migrate op: ${op}` });
        let body: Omit<MigrateOpInput, 'op'>;
        try { body = JSON.parse(await readBody(req, 64 * 1024)) as typeof body; } catch { return json(res, 400, { error: 'invalid json' }); }
        const r = await deps.migrateAction({ ...body, op: op as MigrateOpInput['op'] });
        if (r.status === 'not-found') return json(res, 404, { error: r.output });
        if (r.status === 'invalid') return json(res, 400, { error: r.output });
        return json(res, 200, { ok: r.ok, output: r.output, ...(r.plan ? { plan: r.plan } : {}), ...(r.result ? { result: r.result } : {}) });
      }

      // 资产版本树（Owner 2026-12-18 语义：真源=master，投影=分支；完全用 git）
      const verMatch = path.match(/^\/api\/versioning\/assets(?:\/([^/]+)(?:\/([a-z-]+))?)?$/);
      if (verMatch && req.method === 'GET' && !verMatch[2]) {
        if (!deps.versioningDeps) return json(res, 501, { error: 'versioning 未配置' });
        const env = deps.versioningDeps();
        if (!verMatch[1]) return json(res, 200, { assets: listVersioningAssets(env) });
        const assetId = decodeURIComponent(verMatch[1]);
        // 文件级历史模式：?rev=&path= → 树内任意成员任意 commit 内容
        const fileRev = url.searchParams.get('rev');
        const filePath = url.searchParams.get('path');
        if (fileRev && filePath) {
          const fr = versioningFileAtRev(assetId, fileRev, filePath, env);
          if (fr.status === 'unknown') return json(res, 404, { error: fr.output });
          if (fr.status === 'invalid') return json(res, 400, { error: fr.output });
          return json(res, 200, fr.data);
        }
        const overview = versioningAssetOverview(assetId, env);
        if (!overview) return json(res, 404, { error: `unknown versioning asset: ${assetId}` });
        return json(res, 200, overview);
      }
      if (verMatch && req.method === 'POST') {
        if (!deps.versioningDeps) return json(res, 501, { error: 'versioning 未配置' });
        const env = deps.versioningDeps();
        const assetId = decodeURIComponent(verMatch[1] ?? '');
        const op = verMatch[2] ?? '';
        let body: { confirm?: unknown; platform?: unknown; hash?: unknown };
        try { body = JSON.parse(await readBody(req, 64 * 1024)) as typeof body; } catch { return json(res, 400, { error: 'invalid json' }); }
        if (body.confirm !== true) return json(res, 400, { error: '写操作需要显式确认：confirm=true' });
        const platform = typeof body.platform === 'string' ? body.platform : '';
        const hash = typeof body.hash === 'string' ? body.hash : '';
        const r = op === 'sync-truth'
          ? versioningSyncTruth(assetId, env)
          : op === 'materialize'
            ? (platform ? versioningMaterialize(assetId, platform, env) : { status: 'invalid' as const, ok: false, output: 'platform 必填' })
            : op === 'capture'
              ? (platform ? versioningCapture(assetId, platform, env) : { status: 'invalid' as const, ok: false, output: 'platform 必填' })
              : op === 'replay'
                ? (platform && hash ? versioningReplay(assetId, platform, hash, env) : { status: 'invalid' as const, ok: false, output: 'platform 与 hash 必填' })
                : op === 'adopt-truth'
                  ? (platform ? versioningAdoptTruth(assetId, platform, env) : { status: 'invalid' as const, ok: false, output: 'platform 必填' })
                  : op === 'delete-pointer'
                    ? (platform ? versioningDeletePointer(assetId, platform, env) : { status: 'invalid' as const, ok: false, output: 'platform 必填' })
                    : { status: 'invalid' as const, ok: false, output: `unknown versioning op: ${op}` };
        if (r.status === 'unknown') return json(res, 404, { error: r.output });
        if (r.status === 'invalid') {
          const conflict = (r.data as { conflict?: boolean } | undefined)?.conflict === true;
          const conflictedFiles = (r.data as { conflictedFiles?: string[] } | undefined)?.conflictedFiles ?? [];
          return json(res, conflict ? 409 : 400, conflict ? { conflict: true, conflictedFiles, error: r.output } : { error: r.output });
        }
        return json(res, 200, { ok: r.ok, assetId, op, output: r.output, ...(r.data ?? {}) });
      }

      // 声明（declare，ADR-0011：intake 收编退役）：未声明文件/资产 → 追加 registry.d 声明 → 重采后盖 declared
      if (path === '/api/declare' && req.method === 'POST') {
        if (!deps.declareRegistryFile) return json(res, 500, { error: 'declareRegistryFile 未配置（declare 不可用）' });
        let body: DeclareInput;
        try {
          body = JSON.parse(await readBody(req, 64 * 1024)) as DeclareInput;
        } catch {
          return json(res, 400, { error: 'invalid json' });
        }
        const result = await executeDeclare(body, {
          assets: state.assets,
          entries: deps.registryEntries(),
          registryFile: deps.declareRegistryFile(),
        });
        if (result.status === 'gone') return json(res, 409, { error: result.output });
        if (result.status === 'invalid') return json(res, 400, { error: result.output });
        if (result.status === 'failed') {
          return json(res, 200, { ok: false, output: result.output, truthId: result.truthId });
        }
        deps.onAfterAction?.();
        return json(res, 200, { ok: true, truthId: result.truthId, output: result.output });
      }

      if (deps.staticDir && req.method === 'GET') {
        serveStatic(deps.staticDir, path, res);
        return;
      }

      return json(res, 404, { error: 'not found', path });
    } catch (e) {
      return json(res, 500, { error: String(e).slice(0, 400) });
    }
  };
}
