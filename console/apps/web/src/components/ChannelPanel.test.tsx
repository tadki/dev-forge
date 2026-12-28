import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReconcileItem } from '../types';
import { ChannelPanelView, type RegistrationVerify } from './ChannelPanel';

const driftItem: ReconcileItem = {
  key: 'hook-registration-drift',
  type: 'hook-registration-drift',
  severity: 'warn',
  platform: 'claude-code',
  name: 'Hooks 注册漂移',
  detail: '安装器 verify 检测到注册漂移',
  copies: [{ assetId: 'custom:devforge-hook-registration-verify', name: '缺失：Stop', path: '/home/test/.claude/settings.json', platforms: ['claude-code'] }],
  actions: [
    {
      id: 'reapply',
      direction: 'local-to-platform',
      label: '重跑安装器 merge',
      executable: true,
      steps: [{ type: 'command', cmd: ['node', '/repo/bootstrap/registry-patch.js', 'merge'] }],
    },
  ],
};

function verify(over: Partial<RegistrationVerify> = {}): RegistrationVerify {
  return {
    ok: true,
    missing: [],
    stale: [],
    settingsPath: '/home/test/.claude/settings.json',
    manifestPath: '/repo/bootstrap/hooks-registration.json',
    scriptPath: '/repo/bootstrap/registry-patch.js',
    ...over,
  };
}

describe('ChannelPanelView 生效通道状态分支', () => {
  it('verify OK 且无漂移：显示通过状态、落点观测指针与 ADR-0011 口径注释', () => {
    const html = renderToStaticMarkup(
      <ChannelPanelView verify={verify()} driftItems={[]} onAskMerge={() => undefined} />
    );
    expect(html).toContain('生效通道');
    expect(html).toContain('verify OK');
    expect(html).toContain('无漂移');
    expect(html).toContain('/home/test/.claude/settings.json');
    expect(html).toContain('/repo/bootstrap/hooks-registration.json');
    expect(html).toContain('/repo/bootstrap/registry-patch.js');
    expect(html).toContain('/assets?tab=files');
    expect(html).toContain('宿主文件永不真源');
    expect(html).not.toContain('重跑安装器 merge');
  });

  it('verify 失败（missing）：显示未通过与缺失项', () => {
    const html = renderToStaticMarkup(
      <ChannelPanelView verify={verify({ ok: false, missing: ['Stop', 'PreToolUse'], stale: [] })} driftItems={[]} onAskMerge={() => undefined} />
    );
    expect(html).toContain('verify 未通过');
    expect(html).toContain('缺失');
    expect(html).toContain('Stop');
    expect(html).toContain('PreToolUse');
  });

  it('verify 失败（stale）：显示过期项', () => {
    const html = renderToStaticMarkup(
      <ChannelPanelView verify={verify({ ok: false, missing: [], stale: ['SessionStart'] })} driftItems={[]} onAskMerge={() => undefined} />
    );
    expect(html).toContain('verify 未通过');
    expect(html).toContain('过期');
    expect(html).toContain('SessionStart');
  });

  it('未采集到 verify 记录时显示提示', () => {
    const html = renderToStaticMarkup(
      <ChannelPanelView verify={null} driftItems={[]} onAskMerge={() => undefined} />
    );
    expect(html).toContain('未采集到 verify 记录');
  });

  it('未采集到 verify 记录但存在漂移条目时仍渲染漂移条目与重跑按钮（仅隐藏 verify 状态行）', () => {
    const html = renderToStaticMarkup(
      <ChannelPanelView verify={null} driftItems={[driftItem]} onAskMerge={() => undefined} />
    );
    expect(html).toContain('未采集到 verify 记录');
    expect(html).toContain('Hooks 注册漂移');
    expect(html).toContain('跑安装器 merge');
    expect(html).toMatch(/<button[^>]*>/);
    expect(html).not.toContain('verify OK');
    expect(html).not.toContain('verify 未通过');
  });

  it('存在漂移条目时显示条数与「重跑安装器 merge」按钮', () => {
    const html = renderToStaticMarkup(
      <ChannelPanelView verify={verify({ ok: false, missing: ['Stop'] })} driftItems={[driftItem]} onAskMerge={() => undefined} />
    );
    expect(html).toContain('漂移条目');
    expect(html).toContain('1');
    expect(html).toContain('重跑安装器 merge');
    expect(html).toMatch(/<button[^>]*>/);
  });
});
