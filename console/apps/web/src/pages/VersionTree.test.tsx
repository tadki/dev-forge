import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemberFileBadge } from './VersionTree';
import { memberRows, type VMember } from './version-tree';

function rowFor(member: VMember, kind: string) {
  return memberRows([member], {}, '', kind)[0];
}

describe('MemberFileBadge 渲染', () => {
  it('json 包装成员渲染 json 徽标与「包装文件 · 内容视图」注记', () => {
    const html = renderToStaticMarkup(
      <MemberFileBadge row={rowFor({ rel: 'agent.json', treePath: 'agent.json', truthSha256: 't', pointers: {} }, 'agent')} />
    );
    expect(html).toContain('agent.json');
    expect(html).toMatch(/>json</);
    expect(html).toContain('包装文件 · 内容视图');
  });

  it('md 包装成员渲染 md 徽标与「包装文件 · 正文」注记', () => {
    const html = renderToStaticMarkup(
      <MemberFileBadge row={rowFor({ rel: 'agent.md', treePath: 'agent.md', truthSha256: 't', pointers: {} }, 'agent')} />
    );
    expect(html).toMatch(/>md</);
    expect(html).toContain('包装文件 · 正文');
  });

  it('普通脚本成员不渲染文件类型徽标与包装注记', () => {
    const html = renderToStaticMarkup(
      <MemberFileBadge row={rowFor({ rel: 'demo.sh', treePath: 'demo.sh', truthSha256: 't', pointers: {} }, 'script')} />
    );
    expect(html).toContain('demo.sh');
    expect(html).not.toContain('badge');
    expect(html).not.toContain('包装文件');
  });
});
