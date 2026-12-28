import { describe, expect, it } from 'vitest';
import {
  ASSET_KINDS,
  RELATION_TYPES,
  collectionSchema,
  assetSchema,
  validateCollection,
  assetPayloadIssue,
  payloadSchemas,
  registryEntrySchema,
  refNodeSchema,
  wrappedAgentSchema,
  wrappedSkillSchema,
  wrappedRegistrationSchema,
  wrappedEndpointSchema,
  wrappedFileSchema,
} from './index.js';

const validAsset = {
  id: 'hook-rule:push-guard-master-gate',
  kind: 'hook-rule',
  name: 'main-push 禁令',
  summary: '禁止直推 main/master',
  attach: { level: 'user' },
  applies: { agents: { include: ['Atlas'] }, origin: 'native' },
  enforcement: 'enforced',
  platforms: ['claude-code'],
  tags: ['blocking', 'git'],
  enabled: true,
  source: { collector: 'devforge-hooks', path: '/tmp/rules.json', sha256: 'abc' },
  payload: { on: ['PreToolUse'], action: 'deny' },
};

const validRelation = { from: 'hook-rule:x', to: 'hook-script:y', type: 'mounts' };

const validCollection = {
  collector: 'devforge-hooks',
  collectedAt: '2026-11-03T00:00:00+08:00',
  assets: [validAsset],
  relations: [validRelation],
  diagnostics: [{ level: 'warn', message: 'something', path: '/tmp/x' }],
};

describe('asset schema', () => {
  it('accepts a valid asset', () => {
    expect(assetSchema.parse(validAsset)).toMatchObject({ id: 'hook-rule:push-guard-master-gate' });
  });

  it('rejects unknown kind', () => {
    expect(() => assetSchema.parse({ ...validAsset, kind: 'nope' })).toThrow();
  });

  it('rejects id whose prefix mismatches kind', () => {
    expect(() => assetSchema.parse({ ...validAsset, id: 'hook-script:wrong' })).toThrow(/id prefix/);
  });

  it('rejects invalid attach level', () => {
    expect(() => assetSchema.parse({ ...validAsset, attach: { level: 'galaxy' } })).toThrow();
  });

  it('rejects invalid enforcement', () => {
    expect(() => assetSchema.parse({ ...validAsset, enforcement: 'maybe' })).toThrow();
  });

  it('strips the retired provenance field from legacy assets', () => {
    expect(assetSchema.parse({ ...validAsset, provenance: 'first-party' })).not.toHaveProperty('provenance');
  });

  it('accepts every declared kind with matching id prefix', () => {
    for (const kind of ASSET_KINDS) {
      const a = { ...validAsset, kind, id: `${kind}:sample` };
      expect(assetSchema.parse(a).kind).toBe(kind);
    }
  });
});

describe('collection schema', () => {
  it('accepts a valid collection', () => {
    expect(collectionSchema.parse(validCollection).assets).toHaveLength(1);
  });

  it('rejects unknown relation type', () => {
    expect(() =>
      collectionSchema.parse({ ...validCollection, relations: [{ ...validRelation, type: 'likes' }] })
    ).toThrow();
  });

  it('accepts all declared relation types', () => {
    for (const type of RELATION_TYPES) {
      expect(collectionSchema.parse({ ...validCollection, relations: [{ ...validRelation, type }] }).relations[0].type).toBe(type);
    }
  });

  it('validateCollection returns parsed data', () => {
    const out = validateCollection(validCollection);
    expect(out.collector).toBe('devforge-hooks');
    expect(out.assets[0].kind).toBe('hook-rule');
  });

  it('validateCollection throws with collector context on bad input', () => {
    expect(() => validateCollection({ ...validCollection, assets: [{ ...validAsset, kind: 'bad' }] })).toThrow(/devforge-hooks/);
  });
});

describe('per-kind payload 契约', () => {
  const withPayload = (kind: string, payload: Record<string, unknown>) => ({
    ...validAsset,
    kind,
    id: `${kind}:sample`,
    payload,
  });

  it('每个 kind 都允许空 payload（必填字段清单语义不存在）', () => {
    for (const kind of ASSET_KINDS) {
      expect(assetSchema.safeParse(withPayload(kind, {})).success).toBe(true);
    }
  });

  it('已知键类型不符即拒绝，并指名 kind 与字段路径', () => {
    const r = assetSchema.safeParse(withPayload('skill', { lines: 'many' }));
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.map((i) => i.message).join(';')).toMatch(/payload\/skill lines/);
    }
  });

  it('未知键透传（前向兼容：overlay 的 registry、未来新字段）', () => {
    const r = assetSchema.safeParse(withPayload('instruction', { content: 'x', futureField: { a: 1 }, registry: { declared: true } }));
    expect(r.success).toBe(true);
  });

  it('service.enabled 接受 systemctl 字符串与 repo-sync 布尔两种实况', () => {
    expect(assetSchema.safeParse(withPayload('service', { enabled: 'enabled', active: 'active' })).success).toBe(true);
    expect(assetSchema.safeParse(withPayload('service', { enabled: true, active: 'active' })).success).toBe(true);
    expect(assetSchema.safeParse(withPayload('service', { enabled: 1 })).success).toBe(false);
  });

  it('hook-rule 结构化字段（agents/repoGating/actions）按形状校验', () => {
    const ok = withPayload('hook-rule', {
      agents: { include: ['Atlas'], except: [] },
      repoGating: { in: ['dev-forge'], registered: true },
      actions: [{ op: 'deny', message: 'no', path: 'rules.json' }],
      whenKind: 'ops',
    });
    expect(assetSchema.safeParse(ok).success).toBe(true);
    expect(assetSchema.safeParse(withPayload('hook-rule', { agents: ['Atlas'] })).success).toBe(false);
    expect(assetSchema.safeParse(withPayload('hook-rule', { whenKind: 'sometimes' })).success).toBe(false);
  });

  it('assetPayloadIssue 给出首条违规描述，通过时返回 null', () => {
    expect(assetPayloadIssue({ id: 'skill:x', kind: 'skill', payload: { lines: 3 } })).toBeNull();
    expect(assetPayloadIssue({ id: 'skill:x', kind: 'skill', payload: { lines: '3' } })).toMatch(/lines/);
  });

  it('payloadSchemas 覆盖全部 kind', () => {
    for (const kind of ASSET_KINDS) expect(payloadSchemas[kind]).toBeDefined();
  });

  it('validateCollection 把 payload 违规带到契约边界错误里', () => {
    expect(() =>
      validateCollection({ ...validCollection, assets: [withPayload('agent', { skills: 'not-an-array' })] })
    ).toThrow(/payload\/agent skills/);
  });

  it('agent.mcpAssignments 形状校验（id/name/enabled 必填，transport 可选）', () => {
    const ok = withPayload('agent', {
      mcpAssignments: [
        { id: 'p1', name: 'alpha', transport: 'stdio', enabled: true },
        { id: 'p2', name: 'beta', enabled: false },
      ],
    });
    expect(assetSchema.safeParse(ok).success).toBe(true);
    expect(assetSchema.safeParse(withPayload('agent', { mcpAssignments: [{ id: 'p1', name: 'alpha' }] })).success).toBe(false);
    expect(assetSchema.safeParse(withPayload('agent', { mcpAssignments: [{ id: 'p1', name: 'alpha', enabled: 'yes' }] })).success).toBe(false);
    expect(assetSchema.safeParse(withPayload('agent', { mcpAssignments: [{ name: 'alpha', enabled: true }] })).success).toBe(false);
    expect(assetSchema.safeParse(withPayload('agent', { mcpAssignments: [{ id: 'p1', name: 'alpha', transport: 1, enabled: true }] })).success).toBe(false);
    expect(assetSchema.safeParse(withPayload('agent', { mcpAssignments: 'nope' })).success).toBe(false);
  });
});

describe('registry.d 声明契约（元信息层）', () => {
  it('接受完整声明（match/platforms/meta）', () => {
    const r = registryEntrySchema.safeParse({
      id: 'kol-instructions',
      match: { pathPrefix: '/mnt/d/GodotProjects/king-of-likes/CLAUDE.md' },
      platforms: ['claude-code'],
      meta: { owner: 'jerry', category: 'game', lifecycle: 'stable', criticality: 'medium', runtime: 'both' },
    });
    expect(r.success).toBe(true);
  });

  it('最小声明只有 id 也成立', () => {
    expect(registryEntrySchema.safeParse({ id: 'x' }).success).toBe(true);
  });

  it('platforms 收紧到已注册平台 id', () => {
    expect(registryEntrySchema.safeParse({ id: 'x', platforms: ['hermes'] }).success).toBe(false);
    expect(registryEntrySchema.safeParse({ id: 'x', platforms: ['claude-code', 'multica'] }).success).toBe(true);
  });

  it('kind 覆盖收紧到 ASSET_KINDS', () => {
    expect(registryEntrySchema.safeParse({ id: 'x', kind: 'custom' }).success).toBe(true);
    expect(registryEntrySchema.safeParse({ id: 'x', kind: 'not-a-kind' }).success).toBe(false);
  });

  it('meta 枚举值拼写错误被拒绝（此前静默透传）', () => {
    expect(registryEntrySchema.safeParse({ id: 'x', meta: { lifecycle: 'stablee' } }).success).toBe(false);
    expect(registryEntrySchema.safeParse({ id: 'x', meta: { runtime: 'node' } }).success).toBe(false);
  });

  it('缺 id 被拒绝', () => {
    expect(registryEntrySchema.safeParse({ match: { pathPrefix: '/x' } }).success).toBe(false);
  });

  it('match.ids 精确清单与 exclude 组合', () => {
    expect(
      registryEntrySchema.safeParse({ id: 'x', match: { ids: ['skill:a', 'skill:b'], exclude: { ids: ['skill:b'] } } }).success
    ).toBe(true);
    expect(registryEntrySchema.safeParse({ id: 'x', match: { ids: 'skill:a' } }).success).toBe(false);
    expect(registryEntrySchema.safeParse({ id: 'x', match: { exclude: { idPrefix: ['skill:'] } } }).success).toBe(true);
    expect(registryEntrySchema.safeParse({ id: 'x', match: { exclude: { idPrefix: 1 } } }).success).toBe(false);
  });

  it('refs 为可选 string[]（ADR-0013 registry 闭包）', () => {
    expect(registryEntrySchema.safeParse({ id: 'x', refs: ['skill:a', 'mcp-endpoint:b'] }).success).toBe(true);
    expect(registryEntrySchema.safeParse({ id: 'x', refs: 'skill:a' }).success).toBe(false);
    expect(registryEntrySchema.safeParse({ id: 'x', refs: [1] }).success).toBe(false);
  });
});

describe('资产引用节点与包装文件 schema（ADR-0013 / ADR-0008）', () => {
  describe('refNodeSchema', () => {
    it('接受合法引用节点（kind:name）与可选 pin/overrides', () => {
      expect(refNodeSchema.safeParse({ ref: 'skill:code-review' }).success).toBe(true);
      expect(
        refNodeSchema.safeParse({
          ref: 'mcp-endpoint:github.v2/stdio',
          pin: 'a1b2c3d',
          overrides: { command: 'npx' },
        }).success
      ).toBe(true);
    });

    it('拒绝格式非法的 ref 字符串', () => {
      for (const ref of ['', 'skill', 'skill:', 'Skill:x', '1skill:x', 'skill:bad name', 'skill:a:b']) {
        expect(refNodeSchema.safeParse({ ref }).success).toBe(false);
      }
    });

    it('拒绝非法字段类型', () => {
      expect(refNodeSchema.safeParse({ ref: 123 }).success).toBe(false);
      expect(refNodeSchema.safeParse({ ref: 'skill:x', pin: 1 }).success).toBe(false);
      expect(refNodeSchema.safeParse({ ref: 'skill:x', overrides: ['a'] }).success).toBe(false);
      expect(refNodeSchema.safeParse({ pin: 'abc' }).success).toBe(false);
    });
  });

  describe('wrappedAgentSchema', () => {
    const fullAgent = {
      instructions: 'do things',
      description: 'agent desc',
      model: 'claude-sonnet',
      thinkingLevel: 'high',
      mcp: { github: { command: 'npx', args: ['-y', 'server'] } },
      customArgs: ['--verbose'],
      disabledRuntimeSkills: ['old-skill'],
      skills: [{ name: 'code-review', id: 'skill:code-review', description: 'review', enabled: true }],
      mcpAssignments: [
        { id: 'p1', name: 'alpha', transport: 'stdio', enabled: true },
        { id: 'p2', name: 'beta', enabled: false },
      ],
    };

    it('接受完整包装内容', () => {
      expect(wrappedAgentSchema.safeParse(fullAgent).success).toBe(true);
    });

    it('缺字段通过（全部 optional，兼容增量）', () => {
      expect(wrappedAgentSchema.safeParse({}).success).toBe(true);
      expect(wrappedAgentSchema.safeParse({ instructions: 'only this' }).success).toBe(true);
    });

    it('mcp 槽位接受配置对象或 RefNode', () => {
      expect(
        wrappedAgentSchema.safeParse({
          mcp: { github: { ref: 'mcp-endpoint:github', pin: 'abc123', overrides: { args: [] } } },
        }).success
      ).toBe(true);
      expect(wrappedAgentSchema.safeParse({ mcp: { github: { ref: 'mcp-endpoint:github' } } }).success).toBe(true);
      expect(
        wrappedAgentSchema.safeParse({ mcp: { github: { command: 'npx', args: [] } } }).success
      ).toBe(true);
    });

    it('mcp 槽位带顶层 ref 键的对象必须是合法 RefNode（不得回退成配置对象）', () => {
      expect(wrappedAgentSchema.safeParse({ mcp: { github: { ref: 'bad' } } }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcp: { github: { ref: 'skill:x', pin: 1 } } }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcp: { github: { ref: 123 } } }).success).toBe(false);
      // 口径：合法 RefNode 的未知键按透传语义接受（refNodeSchema 非 strict）
      expect(wrappedAgentSchema.safeParse({ mcp: { github: { ref: 'mcp-endpoint:x', foo: 1 } } }).success).toBe(true);
    });

    it('skills 槽位接受条目或 RefNode，并拒绝非法条目', () => {
      expect(wrappedAgentSchema.safeParse({ skills: [{ ref: 'skill:code-review' }] }).success).toBe(true);
      expect(wrappedAgentSchema.safeParse({ skills: [{ ref: 'skill:code-review', pin: 'abc' }] }).success).toBe(true);
      expect(wrappedAgentSchema.safeParse({ skills: [{ name: 'code-review' }] }).success).toBe(true);
      expect(wrappedAgentSchema.safeParse({ skills: [{ ref: 'bad' }] }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ skills: [{}] }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ skills: [{ name: 1 }] }).success).toBe(false);
    });

    it('mcpAssignments 槽位接受合法条目并拒绝非法形状', () => {
      expect(
        wrappedAgentSchema.safeParse({ mcpAssignments: [{ id: 'p1', name: 'alpha', enabled: true }] }).success
      ).toBe(true);
      expect(
        wrappedAgentSchema.safeParse({ mcpAssignments: [{ id: 'p1', name: 'alpha', transport: 'http', enabled: false }] }).success
      ).toBe(true);
      expect(wrappedAgentSchema.safeParse({ mcpAssignments: [{ id: 'p1', name: 'alpha' }] }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcpAssignments: [{ id: 'p1', name: 'alpha', enabled: 'yes' }] }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcpAssignments: [{ name: 'alpha', enabled: true }] }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcpAssignments: [{ id: 'p1', name: 'alpha', transport: 1, enabled: true }] }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcpAssignments: 'nope' }).success).toBe(false);
    });

    it('类型错误被拒', () => {
      expect(wrappedAgentSchema.safeParse({ instructions: 1 }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ skills: 'nope' }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ mcp: { github: ['nope'] } }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ customArgs: 'x' }).success).toBe(false);
      expect(wrappedAgentSchema.safeParse({ disabledRuntimeSkills: [1] }).success).toBe(false);
    });

    it('未知键透传（looseObject）', () => {
      const r = wrappedAgentSchema.safeParse({ instructions: 'x', futureField: { a: 1 } });
      expect(r.success).toBe(true);
      if (r.success) expect(r.data).toMatchObject({ futureField: { a: 1 } });
    });
  });

  describe('wrappedSkillSchema', () => {
    it('接受完整包装内容', () => {
      const r = wrappedSkillSchema.safeParse({
        content: '# skill',
        command: true,
        scope: 'user',
        files: [{ path: 'scripts/run.sh', content: '#!/bin/sh' }, { path: 'README.md' }],
        labels: ['review'],
      });
      expect(r.success).toBe(true);
    });

    it('缺字段通过', () => {
      expect(wrappedSkillSchema.safeParse({}).success).toBe(true);
    });

    it('类型错误被拒', () => {
      expect(wrappedSkillSchema.safeParse({ command: 'yes' }).success).toBe(false);
      expect(wrappedSkillSchema.safeParse({ labels: 'review' }).success).toBe(false);
      expect(wrappedSkillSchema.safeParse({ files: [{ content: 'x' }] }).success).toBe(false);
      expect(wrappedSkillSchema.safeParse({ files: 'nope' }).success).toBe(false);
    });
  });

  describe('wrappedRegistrationSchema', () => {
    it('接受完整包装内容', () => {
      const r = wrappedRegistrationSchema.safeParse({
        platformId: 'multica',
        description: 'nightly',
        triggers: [{ id: 't1', kind: 'cron', cron_expression: '0 0 * * *', timezone: 'Asia/Shanghai', enabled: true }],
      });
      expect(r.success).toBe(true);
    });

    it('缺字段通过', () => {
      expect(wrappedRegistrationSchema.safeParse({}).success).toBe(true);
      expect(
        wrappedRegistrationSchema.safeParse({ triggers: [{ id: 't1' }, { id: 't2', enabled: false }] }).success
      ).toBe(true);
    });

    it('类型错误被拒', () => {
      expect(wrappedRegistrationSchema.safeParse({ platformId: 1 }).success).toBe(false);
      expect(wrappedRegistrationSchema.safeParse({ triggers: [{ kind: 'cron' }] }).success).toBe(false);
      expect(wrappedRegistrationSchema.safeParse({ triggers: [{ id: 't1', enabled: 'yes' }] }).success).toBe(false);
      expect(wrappedRegistrationSchema.safeParse({ triggers: 'nope' }).success).toBe(false);
    });
  });

  describe('wrappedEndpointSchema', () => {
    it('接受完整包装内容', () => {
      expect(
        wrappedEndpointSchema.safeParse({
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          url: 'https://example.test/mcp',
        }).success
      ).toBe(true);
    });

    it('缺字段通过', () => {
      expect(wrappedEndpointSchema.safeParse({}).success).toBe(true);
      expect(wrappedEndpointSchema.safeParse({ transport: 'sse' }).success).toBe(true);
    });

    it('接受 scope/perAgent/config 槽位（ADR-0012 类2 包装内容）', () => {
      expect(
        wrappedEndpointSchema.safeParse({
          transport: 'stdio',
          scope: 'agent-private',
          perAgent: true,
          config: { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: '«redacted»' } },
        }).success
      ).toBe(true);
      expect(wrappedEndpointSchema.safeParse({ scope: 'pool' }).success).toBe(true);
    });

    it('类型错误被拒', () => {
      expect(wrappedEndpointSchema.safeParse({ transport: 1 }).success).toBe(false);
      expect(wrappedEndpointSchema.safeParse({ args: 'nope' }).success).toBe(false);
      expect(wrappedEndpointSchema.safeParse({ url: false }).success).toBe(false);
      expect(wrappedEndpointSchema.safeParse({ scope: 'other' }).success).toBe(false);
      expect(wrappedEndpointSchema.safeParse({ perAgent: 'yes' }).success).toBe(false);
      expect(wrappedEndpointSchema.safeParse({ config: 'nope' }).success).toBe(false);
    });
  });

  describe('wrappedFileSchema 分派', () => {
    it('按 kind 分派到对应包装 schema', () => {
      const cases: Array<[string, object, object]> = [
        ['agent', { instructions: 'x' }, { instructions: 1 }],
        ['skill', { content: 'x' }, { labels: 'nope' }],
        ['autopilot-registration', { platformId: 'multica' }, { triggers: 'nope' }],
        ['mcp-endpoint', { transport: 'stdio' }, { args: 'nope' }],
      ];
      for (const [kind, ok, bad] of cases) {
        const schema = wrappedFileSchema(kind);
        expect(schema).not.toBeNull();
        expect(schema!.safeParse(ok).success).toBe(true);
        expect(schema!.safeParse(bad).success).toBe(false);
      }
    });

    it('未映射 kind 返回 null', () => {
      expect(wrappedFileSchema('instruction')).toBeNull();
      expect(wrappedFileSchema('custom')).toBeNull();
      expect(wrappedFileSchema('nope')).toBeNull();
    });
  });
});
