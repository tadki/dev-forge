import { describe, expect, it } from 'vitest';
import { memberRows, type VMember, type VUsage } from './version-tree';

describe('memberRows', () => {
  it('marks per-pointer consistency and shared members with their other refs', () => {
    const members: VMember[] = [
      { rel: 'a.sh', treePath: 'a.sh', truthSha256: 't1', pointers: { multica: 't1' } },
      { rel: 'b.sh', treePath: 'b.sh', truthSha256: 't2', pointers: { multica: 't2-EDITED' } },
      { rel: 'c.sh', treePath: 'c.sh', truthSha256: 't3', pointers: {} },
    ];
    const usage: VUsage = {
      'a.sh': { refs: ['ref:x', 'ref:y'], shared: true },
      'b.sh': { refs: ['ref:x'], shared: false },
    };
    const rows = memberRows(members, usage, 'ref:x');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ rel: 'a.sh', consistent: true, shared: true, sharedWith: ['ref:y'] });
    expect(rows[1]).toMatchObject({ rel: 'b.sh', consistent: false, shared: false });
    expect(rows[2]).toMatchObject({ rel: 'c.sh', consistent: true }); // 无指针 = 无漂移概念
  });

  it('sorts by rel', () => {
    const members: VMember[] = [
      { rel: 'z.sh', treePath: 'z', truthSha256: 't', pointers: {} },
      { rel: 'a.sh', treePath: 'a', truthSha256: 't', pointers: {} },
    ];
    expect(memberRows(members, {}).map((r) => r.rel)).toEqual(['a.sh', 'z.sh']);
  });

  it('adds file-type badges by treePath suffix (.md/.json only) and wrapper notes for wrapped members', () => {
    const members: VMember[] = [
      { rel: 'agent.md', treePath: 'agent.md', truthSha256: 't1', pointers: {} },
      { rel: 'agent.json', treePath: 'agent.json', truthSha256: 't2', pointers: {} },
      { rel: 'scripts/run.sh', treePath: 'scripts/run.sh', truthSha256: 't3', pointers: {} },
      { rel: 'notes.md', treePath: 'notes.md', truthSha256: 't4', pointers: {} },
    ];
    const rows = memberRows(members, {}, '', 'agent');
    expect(rows.find((r) => r.rel === 'agent.md')).toMatchObject({ fileKind: 'md', wrapper: true, wrapperNote: '包装文件 · 正文' });
    expect(rows.find((r) => r.rel === 'agent.json')).toMatchObject({ fileKind: 'json', wrapper: true, wrapperNote: '包装文件 · 内容视图' });
    expect(rows.find((r) => r.rel === 'scripts/run.sh')).toMatchObject({ fileKind: null, wrapper: true });
    expect(rows.find((r) => r.rel === 'notes.md')).toMatchObject({ fileKind: 'md', wrapper: true });
  });

  it('does not badge or annotate ordinary file compositions (.sh/.py)', () => {
    const members: VMember[] = [
      { rel: 'run.sh', treePath: 'run.sh', truthSha256: 't1', pointers: {} },
      { rel: 'lib/tool.py', treePath: 'lib/tool.py', truthSha256: 't2', pointers: {} },
    ];
    const rows = memberRows(members, {}, '', 'script');
    for (const r of rows) {
      expect(r.fileKind).toBeNull();
      expect(r.wrapper).toBe(false);
      expect(r.wrapperNote).toBeUndefined();
    }
  });

  it('detects wrapper members by path even without wrapper kind', () => {
    const members: VMember[] = [
      { rel: 'SKILL.md', treePath: 'SKILL.md', truthSha256: 't1', pointers: {} },
      { rel: 'skill.json', treePath: 'skill.json', truthSha256: 't2', pointers: {} },
    ];
    const rows = memberRows(members, {}, '', 'custom');
    expect(rows.every((r) => r.wrapper)).toBe(true);
    expect(rows.find((r) => r.rel === 'SKILL.md')?.wrapperNote).toBe('包装文件 · 正文');
    expect(rows.find((r) => r.rel === 'skill.json')?.wrapperNote).toBe('包装文件 · 内容视图');
  });
});
