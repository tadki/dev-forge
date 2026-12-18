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
});
