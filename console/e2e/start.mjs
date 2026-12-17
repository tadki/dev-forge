import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// e2e 真源仓：独立 git 仓（adopt 守卫要求 assetRoot 是独立仓；绝不外溢到母仓）
const assetsRepo = join(here, 'test-results', 'assets-repo');
rmSync(assetsRepo, { recursive: true, force: true });
mkdirSync(join(assetsRepo, 'versioning', 'demo'), { recursive: true });
copyFileSync(join(here, 'fixtures', 'versioning', 'demo', 'demo.sh'), join(assetsRepo, 'versioning', 'demo', 'demo.sh'));
execFileSync('git', ['init', '-q', assetsRepo]);
execFileSync('git', ['-C', assetsRepo, 'add', '-A']);
execFileSync('git', ['-C', assetsRepo, '-c', 'user.name=e2e', '-c', 'user.email=e2e@local', 'commit', '-q', '-m', 'seed assets repo']);
const tpl = readFileSync(join(here, 'fixtures.config.yaml'), 'utf8');
const configPath = '/tmp/forge-console-e2e.config.yaml';
writeFileSync(
  configPath,
  tpl
    .replace('FIXTURES_DIR_PLACEHOLDER', join(here, 'fixtures'))
    // 声明与本地库都落在 e2e 目录内：CI 机器上没有 /home/jerry/... 绝对路径
    .replace('REGISTRY_DIR_PLACEHOLDER', join(here, 'fixtures', 'registry.d'))
    .replace('STORE_DIR_PLACEHOLDER', join(here, 'test-results', 'first-party'))
    // 版本树隔离：e2e 用自带的 fixtures/versioning（假真源 + 假 registry），不碰机器本地状态
    .replace('ASSET_ROOT_PLACEHOLDER', assetsRepo)
    .replace('VERSIONING_ROOT_PLACEHOLDER', join(here, 'test-results', 'versioning'))
    .replace('FORGE_REGISTRY_PLACEHOLDER', join(here, 'fixtures', 'versioning', 'forge-registry.json'))
    .replace('E2E_PROJECTIONS_PLACEHOLDER', join(here, 'test-results', 'projections'))
);

// 种子库记录 = fixture 完整内容 + 库内版本标注：内容等价（agents 详情断言仍命中）、
// 指纹与采集不同（触发 store-drift 展示，Owner 模型：展示以库为唯一真源）
const coreFixture = JSON.parse(readFileSync(join(here, 'fixtures', 'core.json'), 'utf8'));
const findAssetById = (o, id) => {
  if (Array.isArray(o)) { for (const x of o) { const hit = findAssetById(x, id); if (hit) return hit; } return null; }
  if (o && typeof o === 'object') {
    if (o.id === id) return o;
    for (const v of Object.values(o)) { const hit = findAssetById(v, id); if (hit) return hit; }
  }
  return null;
};
const frontiFixture = findAssetById(coreFixture, 'agent:fronti');
const seededPayload = frontiFixture
  ? { ...frontiFixture.payload, instructions: `${frontiFixture.payload.instructions}\n\n（库内真源版本——指纹与采集不符，供对账用例）` }
  : { instructions: '库内旧版本（真源）' };

// 预置一条与 fixture 指纹不符的库内副本（hash 故意不匹配）→ 触发 store-drift 双向动作用例
// 版本树/投影 e2e 产物每次运行前清空（自包含：不依赖上次残留，也不留脏状态给下次）
const vRoot = join(here, 'test-results', 'versioning');
rmSync(vRoot, { recursive: true, force: true });
rmSync(join(here, 'test-results', 'projections'), { recursive: true, force: true });
const storeDir = join(here, 'test-results', 'first-party');
rmSync(storeDir, { recursive: true, force: true });
mkdirSync(storeDir, { recursive: true });
writeFileSync(
  join(storeDir, 'agent_fronti-seeded.json'),
  JSON.stringify(
    {
      id: 'agent:fronti',
      kind: 'agent',
      name: 'Fronti',
      declaredBy: 'multica-platform-agents',
      savedAt: '2026-11-06T00:00:00Z',
      updatedAt: '2026-11-06T00:00:00Z',
      hashVersion: 3,
      hash: 'seeded-old-fingerprint',
      asset: {
        id: 'agent:fronti',
        kind: 'agent',
        name: 'Fronti',
        summary: '',
        attach: { level: 'platform', ref: 'multica' },
        enforcement: 'enforced',
        platforms: ['multica'],
        provenance: 'first-party',
        tags: [],
        enabled: true,
        source: { collector: 'multica', path: 'multica://agents/fronti-1' },
        payload: {
          ...seededPayload,
          registry: { declared: true, declaredBy: 'multica-platform-agents' },
        },
      },
    },
    null,
    2
  )
);

const child = spawn('node', [join(here, '..', 'packages', 'server', 'dist', 'index.js')], {
  env: {
    ...process.env,
    FORGE_CONSOLE_TOKEN: 'e2e-token-123',
    FORGE_CONSOLE_PORT: '7390',
    FORGE_CONSOLE_BIND: '127.0.0.1',
    FORGE_CONSOLE_WATCH: 'off',
    FORGE_CONSOLE_DRY_ACTIONS: '1',
    FORGE_CONSOLE_CONFIG: configPath,
  },
  stdio: 'inherit',
});
const bye = () => child.kill('SIGTERM');
process.on('SIGTERM', bye);
process.on('SIGINT', bye);
child.on('exit', (code) => process.exit(code ?? 0));
