// 类 1 平台落点影子 git（migration.md「两类投影都走投影线」）：
// 不移动平台文件；扫描/同步器对平台落点文件按指纹变化提交到 projection/<platform> 分支。
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetTree } from './tree.js';
import { captureShadow } from './shadow.js';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'shadow-'));
  const deps = { treeRoot: join(root, 'trees') };
  const t = AssetTree.open('hook-rule:demo', deps);
  t.syncTruth([{ treePath: 'rules/deny.sh', content: 'deny v1' }], 'sync: v1');
  return { root, deps, t };
}

describe('captureShadow (class-1 platform落点影子 git)', () => {
  it('commits platform-side changes into projection/<platform> without moving files', () => {
    const { root, deps, t } = setup();
    const platformPath = join(root, 'platform', 'rules', 'deny.sh');
    mkdirSync(join(platformPath, '..'), { recursive: true });
    writeFileSync(platformPath, 'deny v1');
    const map = [{ platformPath, treePath: 'rules/deny.sh' }];

    // 基线：投影分支建立（以平台当前内容为准，msg 注明 shadow baseline）
    const r1 = captureShadow(t, 'claude-code', map);
    expect(r1.changed).toBe(true);
    expect(t.readFile('projection/claude-code', 'rules/deny.sh')!.toString()).toBe('deny v1');

    // 平台侧被外部改 → 捕获；真源不受影子提交影响
    writeFileSync(platformPath, 'deny v2 (platform edited)');
    const r2 = captureShadow(t, 'claude-code', map);
    expect(r2.changed).toBe(true);
    expect(t.readFile('projection/claude-code', 'rules/deny.sh')!.toString()).toBe('deny v2 (platform edited)');
    expect(t.readFile('truth', 'rules/deny.sh')!.toString()).toBe('deny v1');

    // 无变化 → 不提交（防 watcher 刷屏）
    const r3 = captureShadow(t, 'claude-code', map);
    expect(r3.changed).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});
