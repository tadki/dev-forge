import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RefsPanelView, type RefEdge } from './RefsPanel';

function edge(over: Partial<RefEdge> = {}): RefEdge {
  return { from: 'agent:fronti', to: 'skill:recall', status: 'floating', ...over };
}

describe('RefsPanelView 引用区块', () => {
  it('有引用时列出 from 与状态徽标（pin-match / floating / pin-behind）', () => {
    const entries: RefEdge[] = [
      edge({ from: 'agent:a', status: 'pin-match', pin: 'abcdef123456' }),
      edge({ from: 'agent:b', status: 'floating' }),
      edge({ from: 'agent:c', status: 'pin-behind', pin: '000000000000' }),
    ];
    const html = renderToStaticMarkup(<RefsPanelView entries={entries} />);
    expect(html).toContain('引用');
    expect(html).toContain('agent:a');
    expect(html).toContain('agent:b');
    expect(html).toContain('agent:c');
    expect(html).toContain('pin-match');
    expect(html).toContain('floating');
    expect(html).toContain('落后');
    expect(html).toContain('badge-warn');
  });

  it('dangling 引用标红（badge-bad）', () => {
    const html = renderToStaticMarkup(
      <RefsPanelView entries={[edge({ from: 'agent:x', to: 'skill:missing', status: 'dangling' })]} />
    );
    expect(html).toContain('agent:x');
    expect(html).toContain('dangling');
    expect(html).toContain('badge-bad');
  });

  it('无引用显示空态', () => {
    const html = renderToStaticMarkup(<RefsPanelView entries={[]} />);
    expect(html).toContain('暂无');
  });
});
