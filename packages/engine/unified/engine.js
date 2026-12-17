'use strict';
// engine.js - unified hook engine v2 main flow (SEE-1330 P0)
// Config-driven: loads rules-v2.json (rules.d/*.json overlays), evaluates
// on/agents/when/one_shot per rule, executes action[] (deny/context/modify/
// run_script), emits CC hookSpecificOutput JSON on stdout.
// 硬约束 fail-open（计划 §6 P0）：引擎任何异常 → 不输出任何协议 JSON + exit 0，
// 入口层据此透传原 stdin；所有入口错误写 hook-fire.log 审计行。
// 输出为空 = 无规则命中 → 入口层透传。

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const validator = require('../validate-rules.js');
const { createEvaluator } = require('./when-ops.js');

const AGENT_NAME = process.env.MULTICA_AGENT_NAME || '';
const HOOK_SCOPE_ID = process.env.HOOK_SCOPE_ID || '';

// ---- firelog（三级落点复用 v1 约定；HOOK_FIRE_LOG 供测试注入） ----

function resolveFirelogPath() {
  if (process.env.HOOK_FIRE_LOG) return process.env.HOOK_FIRE_LOG;
  const candidates = [
    process.env.PROJECT_ROOT,
    process.env.CLAUDE_PROJECT_DIR,
    process.env.PWD || '',
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, '.claude'))) return path.join(dir, '.claude', 'hook-fire.log');
  }
  const pwd = process.env.PWD || '';
  try {
    for (const ent of fs.readdirSync(pwd, { withFileTypes: true })) {
      if (ent.isDirectory() && fs.existsSync(path.join(pwd, ent.name, '.claude'))) {
        return path.join(pwd, ent.name, '.claude', 'hook-fire.log');
      }
    }
  } catch (e) { /* PWD 不可读 → 全局兜底 */ }
  return path.join(process.env.HOME || '/tmp', '.claude', 'hook-fire.log');
}

function firelog(logFile, line) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')}] ${line}\n`);
  } catch (e) { /* firelog 失败绝不影响主流程 */ }
}

function sanitizeName(name) {
  return String(name).replace(/[^a-zA-Z0-9_-]/g, '-');
}

// ---- 可配置根（拆库口子，Owner 2026-12-16）----
// 机制与内容可分离部署：规则根 / 脚本根（${HOOKS_DIR} 解析目标）/ 仓库注册表 / state 根。
// 解析顺序：环境变量 > 引擎目录 engine-paths.json（HOOKS_CONFIG_FILE 可覆写）> 现行默认（与引擎同目录）。
// 显式配置的规则根缺失时不静默回落到别处（防异构规则集；main 记 ERROR 审计行）。
const ENGINE_DIR = __dirname;
function loadEnginePathsFrom(cfgPath) {
  const out = { rulesDir: '', scriptsDir: '', repoRegistry: '', stateDir: '', error: '' };
  try {
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {};
      for (const k of ['rulesDir', 'scriptsDir', 'repoRegistry', 'stateDir']) {
        if (typeof raw[k] === 'string' && raw[k]) {
          out[k] = path.isAbsolute(raw[k]) ? raw[k] : path.resolve(path.dirname(cfgPath), raw[k]);
        }
      }
    }
  } catch (e) {
    out.error = `engine-paths-parse file=${cfgPath} err=${e.message}`;
  }
  return out;
}
function loadEnginePaths() {
  // 受管配置查找序：HOOKS_CONFIG_FILE > unified/（引擎同目录）> 上级 packages/engine/
  if (process.env.HOOKS_CONFIG_FILE) return loadEnginePathsFrom(process.env.HOOKS_CONFIG_FILE);
  const same = path.join(ENGINE_DIR, 'engine-paths.json');
  if (fs.existsSync(same)) return loadEnginePathsFrom(same);
  const parent = path.join(path.dirname(ENGINE_DIR), 'engine-paths.json');
  if (fs.existsSync(parent)) return loadEnginePathsFrom(parent);
  return { rulesDir: '', scriptsDir: '', repoRegistry: '', stateDir: '', error: '' };
}
const ENGINE_PATHS = loadEnginePaths();
const RULES_DIR = process.env.HOOKS_RULES_DIR || ENGINE_PATHS.rulesDir || '';
const SCRIPTS_DIR = process.env.HOOKS_SCRIPTS_DIR || ENGINE_PATHS.scriptsDir || '';

function resolveRepoRegistryPath() {
  if (process.env.HOOK_REPO_REGISTRY) return process.env.HOOK_REPO_REGISTRY;
  if (ENGINE_PATHS.repoRegistry) return ENGINE_PATHS.repoRegistry;
  if (RULES_DIR) {
    const cand = path.join(RULES_DIR, 'repos.json');
    if (fs.existsSync(cand)) return cand;
  }
  return path.join(ENGINE_DIR, 'repos.json');
}

// ---- 配置发现与加载 ----

function findConfigFile() {
  if (process.env.UNIFIED_RULES_FILE) return process.env.UNIFIED_RULES_FILE;
  // 拆库口子：显式规则根优先（内容在资产库）；缺失时直接判定未部署，不落到旧布局
  if (RULES_DIR) {
    const configured = path.join(RULES_DIR, 'rules-v2.json');
    if (fs.existsSync(configured)) return configured;
    return null;
  }
  // P1 cutover 修正：全局部署位（引擎运行物所在目录）优先 —— 配置单一真源。
  // 事故根因（2026-09-20）：per-checkout 配置优先使各在跑会话按各自 checkout
  // 的异构 v2 配置求值（规则集互不一致 + 与 v1 双轨），违背空规则灰度前提。
  // checkout 内的 rules-v2.json 仅在全局部署位缺配置时兜底（P4 收敛后保留为安全网）。
  const deployCandidate = path.join(ENGINE_DIR, 'rules-v2.json');
  if (fs.existsSync(deployCandidate)) return deployCandidate;
  const startDirs = [];
  for (const d of [process.env.PROJECT_ROOT, process.env.CLAUDE_PROJECT_DIR, process.env.PWD || '']) {
    if (d && !startDirs.includes(d)) startDirs.push(d);
  }
  const pwd = process.env.PWD || '';
  if (pwd) {
    try {
      for (const ent of fs.readdirSync(pwd, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          const sub = path.join(pwd, ent.name);
          if (!startDirs.includes(sub)) startDirs.push(sub);
        }
      }
    } catch (e) { /* ignore */ }
  }
  for (const dir of startDirs) {
    const candidate = path.join(dir, '.claude', 'hooks', 'unified', 'rules-v2.json');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function loadConfig(configFile, logFile) {
  let raw;
  try {
    raw = fs.readFileSync(configFile, 'utf8');
  } catch (e) {
    firelog(logFile, `[unified-hook] ERROR config-read file=${configFile} err=${e.message}`);
    return null;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (e) {
    firelog(logFile, `[unified-hook] ERROR config-parse file=${configFile} err=${e.message}`);
    return null;
  }
  if (!config || !Array.isArray(config.rules)) {
    firelog(logFile, `[unified-hook] ERROR config-schema file=${configFile} err=rules 数组缺失`);
    return null;
  }
  return config;
}

// ---- 规则求值 ----

function ruleOnMatches(rule, hookEvent) {
  const on = rule.on;
  if (!on || typeof on !== 'object') return true;
  if (Array.isArray(on.in)) return on.in.includes(hookEvent);
  if (Array.isArray(on.except)) return !on.except.includes(hookEvent);
  return true;
}

function ruleAgentsMatch(rule) {
  const agents = rule.agents;
  if (!agents || typeof agents !== 'object') return true;
  const include = Array.isArray(agents.include) ? agents.include : [];
  const except = Array.isArray(agents.except) ? agents.except : [];
  if (except.includes(AGENT_NAME)) return false;
  if (include.length > 0 && !include.includes(AGENT_NAME)) return false;
  return true;
}

// SEE-1388 §SPEC-012（fingerprint 86b6d04cc555）：哨兵单根化 + GC。
// 主根 = 部署位 state/（HOOK_STATE_DIR 可覆写），读+写均为权威落点（事故 7 防线保留），
// /tmp/.hook-fired-* 旧双根根之一停止写入：兼容路径降级为只读（存量测试断言/人工排查）；
// GC = ①命中写入主根后删除同键 /tmp 旧哨兵（每 run 收敛一档，双根计数不再失衡增长）；
//    ②每次引擎运行扫描 /tmp/.hook-fired-* 中 mtime 超 SENTINEL_TTL_MS 的孤儿哨兵直接 GC。
// SEE-1430 state-root 修补：部署位 = 本检出 unified/，兜底随部署位自定位（与
// dispatcher 相对路由、firelog lib 深度同型）；HOOK_STATE_DIR 覆写保留。
const STATE_ROOT = process.env.HOOK_STATE_DIR || ENGINE_PATHS.stateDir || path.join(ENGINE_DIR, 'state');
const SENTINEL_TTL_MS = 24 * 60 * 60 * 1000;

// SEE-1333 §SPEC-013 隔离 invariant（组合语义，Owner 组合框架裁定 2026-09-21）：
// sentinel 键 = <rule>-<各 id 分量 join('-')>；agent 恒为存量规则的组合分量，
// 跨 agent 隔离由键组合天然保证，不依赖 agents 门控。
function sentinelKey(rule, windowId) {
  return '/tmp/.hook-fired-' + sanitizeName(rule.name) + '-' + windowId;
}

function primaryKey(rule, windowId) {
  return path.join(STATE_ROOT, path.basename(sentinelKey(rule, windowId)));
}

function checkSentinel(rule, windowId) {
  const key = primaryKey(rule, windowId);
  try {
    if (fs.existsSync(key) || fs.existsSync(sentinelKey(rule, windowId))) return { skip: true };
  } catch (e) { /* sentinel 不可读 → 放行（fail-open） */ }
  return { skip: false, key, compat: sentinelKey(rule, windowId) };
}

function writeSentinel(key, compat) {
  if (!key) return;
  try {
    fs.mkdirSync(path.dirname(key), { recursive: true });
    fs.writeFileSync(key, '');
    if (compat) {
      try { fs.unlinkSync(compat); } catch (e) { /* 不存在即为 GC 目标态 */ }
    }
  } catch (e) { /* 写失败仅影响幂等，不阻断 */ }
}

// 孤儿哨兵 GC（/tmp/.hook-fired-* mtime 超龄即删；失败静默，不影响主流程）
function gcLegacySentinels(root) {
  try {
    for (const name of fs.readdirSync(root)) {
      if (!name.startsWith('.hook-fired-')) continue;
      const p = path.join(root, name);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > SENTINEL_TTL_MS) fs.unlinkSync(p);
      } catch (e) { /* 单文件失败跳过 */ }
    }
  } catch (e) { /* /tmp 不可读 → 跳过 */ }
}

// SEE-1621 R2：压缩后补投的 session 级待提醒状态。PostCompact 记账（pending_set），
// 下一次 PreToolUse 消费并注入（pending_context）；同一 compact 只补投一次。
// 文件名按 session 隔离；session 缺失时拒绝写入/消费（防跨会话串扰，fail-open 审计）。
function pendingKeyPath(key, sessionId) {
  return path.join(STATE_ROOT, 'pending-' + sanitizeName(key) + '-' + sanitizeName(sessionId));
}

function setPending(key, sessionId, logFile, ruleName) {
  if (!sessionId) {
    firelog(logFile, `[unified-hook] WARN pending-set-skip rule=${ruleName} reason=no-session-id`);
    return;
  }
  try {
    fs.mkdirSync(STATE_ROOT, { recursive: true });
    fs.writeFileSync(pendingKeyPath(key, sessionId), '');
    firelog(logFile, `[unified-hook] pending-set rule=${ruleName} key=${key} session=${sanitizeName(sessionId)}`);
  } catch (e) {
    firelog(logFile, `[unified-hook] ERROR pending-set rule=${ruleName} err=${e.message}`);
  }
}

function consumePending(key, sessionId, logFile, ruleName) {
  if (!sessionId) {
    firelog(logFile, `[unified-hook] WARN pending-consume-skip rule=${ruleName} reason=no-session-id`);
    return false;
  }
  const p = pendingKeyPath(key, sessionId);
  try {
    if (!fs.existsSync(p)) return false;
    fs.unlinkSync(p);
    firelog(logFile, `[unified-hook] pending-consumed rule=${ruleName} key=${key} session=${sanitizeName(sessionId)}`);
    return true;
  } catch (e) {
    firelog(logFile, `[unified-hook] ERROR pending-consume rule=${ruleName} err=${e.message}`);
    return false;
  }
}

// 待提醒标记同 one_shot 哨兵生命周期：session 结束后未再调工具的超龄标记 GC
function gcPendingMarkers() {
  try {
    for (const name of fs.readdirSync(STATE_ROOT)) {
      if (!name.startsWith('pending-')) continue;
      const p = path.join(STATE_ROOT, name);
      try {
        if (Date.now() - fs.statSync(p).mtimeMs > SENTINEL_TTL_MS) fs.unlinkSync(p);
      } catch (e) { /* 单文件失败跳过 */ }
    }
  } catch (e) { /* state 根不可读 → 跳过 */ }
}

// P1 通道桥接：脚本 ${HOOKS_DIR} 占位解析为 hooks 根目录（仓库布局与全局部署位一致）
function resolveScriptPath(p, hooksDir) {
  const expanded = String(p || '').replace(/^\$\{HOOKS_DIR\}/, hooksDir);
  if (path.isAbsolute(expanded)) return expanded;
  return path.join(hooksDir, expanded);
}

function runScriptAction(action, payload, logFile, ruleName, hooksDir) {
  const timeout = typeof action.timeout_ms === 'number' ? action.timeout_ms : 10000;
  const args = Array.isArray(action.args) ? action.args.map(String) : [];
  const scriptPath = resolveScriptPath(action.path, hooksDir);
  const denyCodes = Array.isArray(action.deny_exit_codes) ? action.deny_exit_codes : [];
  // on_fail: open（fail-open 缺省，一切失败放行）| close（fail-close 例外项，如 gdformat）
  const onFail = action.on_fail === 'close' ? 'close' : 'open';
  try {
    const stdout = execFileSync(scriptPath, args, {
      input: JSON.stringify(payload),
      timeout,
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        HOOK_SCOPE_ID: process.env.HOOK_SCOPE_ID || '',
        // 拆库（2026-12-16）：业务脚本（资产库 hooks/scripts/）经此定位引擎侧单源 lib
        HOOK_FIRE_PATH_LIB: path.join(ENGINE_DIR, '..', 'scripts', 'lib', 'hook-fire-path.lib.sh'),
      }),
    });
    let protocol = null;
    let text = String(stdout || '').trim();
    if (text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.hookSpecificOutput) protocol = parsed;
      } catch (e) { /* 非 JSON stdout → 按 inject_stdout 文本处理 */ }
    }
    if (protocol) return { protocol };
    if (action.inject_stdout === true && text) return { contextMessage: text };
    return {};
  } catch (e) {
    const status = typeof e.status === 'number' ? e.status : null;
    const stderrText = String(e.stderr || '').trim();
    // deny_exit_codes 命中 = 故意拦截通道 → 引擎将脚本非零退出转义为 CC 协议（无条件，与 on_fail 无关）
    if (status !== null && denyCodes.includes(status)) {
      if (String(payload.hook_event_name || '') === 'PreToolUse') {
        // PreToolUse：exit 2+stderr → deny JSON（stderr 为 reason，保真脚本文案）
        firelog(logFile, `[unified-hook] run-script-exit2 rule=${ruleName} code=${status} -> deny`);
        return { denied: true, denyMessage: stderrText || `[${ruleName}] script exit ${status}` };
      }
      // 非 PreToolUse：无 deny 协议位 → 保真为 exit 2 + stderr 直通通道
      firelog(logFile, `[unified-hook] run-script-exit2 rule=${ruleName} code=${status} (exit2 channel forward)`);
      return { exitChannel: { code: status, stderr: stderrText } };
    }
    // 超时：on_fail=close（fail-close 例外项）→ 拦截语义；缺省 open → 放行 + 审计
    if (e.signal === 'SIGTERM' || (e.code === 'ETIMEDOUT' && !status)) {
      if (onFail === 'close') {
        firelog(logFile, `[unified-hook] run-script-timeout rule=${ruleName} timeout_ms=${timeout} -> fail-close`);
        if (String(payload.hook_event_name || '') === 'PreToolUse') {
          return { denied: true, denyMessage: `[${ruleName}] script timeout after ${timeout}ms` };
        }
        return { exitChannel: { code: 2, stderr: `[${ruleName}] script timeout after ${timeout}ms` } };
      }
      firelog(logFile, `[unified-hook] run-script-timeout rule=${ruleName} timeout_ms=${timeout} -> fail-open`);
      return {};
    }
    // 计划 §7：其余失败 fail-open 透传 —— 脚本失败仅审计，不产生拦截输出
    firelog(logFile, `[unified-hook] ERROR run-script rule=${ruleName} path=${scriptPath} err=${e.message}`);
    return {};
  }
}

function evaluateActions(actions, payload, logFile, ruleName, hooksDir, opts) {
  // deny 命中为终态短路后续（计划 §2.3）；context 叠加；exit2 通道仅无 deny 时生效
  // opts.skipScripts（§SPEC-017）: 前序规则已 deny 时跳过 run_script 执行 —— 副作用
  // 短路优先于脚本动态 deny 文案（config deny 文案聚合不受影响）。
  const skipScripts = !!(opts && opts.skipScripts);
  const sessionId = (opts && opts.sessionId) || '';
  const result = { denied: false, denyMessage: '', contextMessages: [], modified: false, protocol: null, exitChannel: null, scriptDeny: false, scriptSkipped: false };
  for (const action of actions) {
    if (!action || typeof action !== 'object') continue;
    if (result.denied) break;
    switch (action.op) {
      case 'deny':
        result.denied = true;
        result.denyMessage = action.message || '';
        break;
      case 'context':
        if (action.message) result.contextMessages.push(action.message);
        break;
      case 'pending_set':
        setPending(action.key, sessionId, logFile, ruleName);
        break;
      case 'pending_context':
        // 仅当本 session 存在待提醒标记时注入，并原子消费（同一 compact 只补投一次）
        if (consumePending(action.key, sessionId, logFile, ruleName) && action.message) {
          result.contextMessages.push(action.message);
        }
        break;
      case 'modify':
        result.modified = true;
        break;
      case 'run_script': {
        if (skipScripts) {
          // 已 deny：不执行脚本（零副作用），firelog 留痕可观测
          firelog(logFile, `[unified-hook] run-script-skipped rule=${ruleName} reason=already_denied (§SPEC-017 side-effect short-circuit)`);
          result.scriptSkipped = true;
          break;
        }
        const r = runScriptAction(action, payload, logFile, ruleName, hooksDir);
        if (r.protocol) { result.protocol = r.protocol; return result; }
        if (r.denied) { result.denied = true; result.denyMessage = r.denyMessage; result.scriptDeny = true; return result; }
        if (r.exitChannel && !result.exitChannel) result.exitChannel = r.exitChannel;
        if (r.contextMessage) result.contextMessages.push(r.contextMessage);
        break;
      }
      default:
        break;
    }
  }
  return result;
}

// ---- 主流程 ----

function main() {
  let input = '';
  try {
    input = fs.readFileSync(0, 'utf8');
  } catch (e) {
    // stdin 不可读：无法求值任何规则 → fail-open 静默
    process.exit(0);
  }

  const logFile = resolveFirelogPath();
  if (ENGINE_PATHS.error) firelog(logFile, `[unified-hook] WARN ${ENGINE_PATHS.error}`);

  // /tmp 旧双根哨兵 GC（超龄孤儿清理；窗口语义与 fail-open 不受影响）
  gcLegacySentinels('/tmp');
  // 待提醒标记 GC（session 结束后未再调工具的超龄 pending 清理）
  gcPendingMarkers();

  let payload;
  try {
    payload = JSON.parse(input);
  } catch (e) {
    firelog(logFile, `[unified-hook] ERROR payload-parse err=${e.message} bytes=${input.length}`);
    process.exit(0); // 非 JSON 载荷 → 无输出，入口透传
  }

  const hookEvent = String(payload.hook_event_name || '');
  // SEE-1621 R2：pending 补投按 CC session 隔离；payload.session_id 优先
  const sessionId = String(payload.session_id || process.env.CLAUDE_CODE_SESSION_ID || '');

  const configFile = findConfigFile();
  if (!configFile) {
    // 显式配置的规则根缺失 = 部署错误，留审计行；未部署（无配置）→ 静默零行为
    if (RULES_DIR) firelog(logFile, `[unified-hook] ERROR rules-root-missing dir=${RULES_DIR}`);
    process.exit(0);
  }
  const config = loadConfig(configFile, logFile);
  if (!config) process.exit(0);

  const allRules = config.rules.slice();
  // P1 lane 解耦：挂载规则由独立文件承载（rules.d/*.json，Bachi lane 所有），
  // 不与 rules-v2.json 规则段（Fronti lane 所有）交叉编辑
  try {
    const rulesDir = path.join(path.dirname(configFile), 'rules.d');
    if (fs.existsSync(rulesDir)) {
      for (const f of fs.readdirSync(rulesDir).sort()) {
        if (!f.endsWith('.json')) continue;
        try {
          const part = JSON.parse(fs.readFileSync(path.join(rulesDir, f), 'utf8'));
          if (part && Array.isArray(part.rules)) allRules.push(...part.rules);
        } catch (e) {
          firelog(logFile, `[unified-hook] ERROR rules-d-parse file=${f} err=${e.message}`);
        }
      }
    }
  } catch (e) {
    firelog(logFile, `[unified-hook] ERROR rules-d-scan err=${e.message}`);
  }

  const evaluator = createEvaluator(payload, {
    cwd: process.env.PWD || '',
    projectRoot: process.env.PROJECT_ROOT || process.env.CLAUDE_PROJECT_DIR || '',
    taskId: process.env.MULTICA_TASK_ID || '',
    // repo op 注册表：显式配置优先（HOOK_REPO_REGISTRY / engine-paths.json / 规则根下 repos.json），
    // 否则回落引擎同目录 repos.json（现行部署）
    registryPath: resolveRepoRegistryPath(),
    warn: (msg) => firelog(logFile, '[unified-hook] WARN ' + msg),
  });

  const firedNames = [];
  let denied = false;
  const denyParts = [];
  let exitChannel = null;
  const contextMessages = [];
  let modified = false;
  let scriptProtocol = null;
  let evaluated = 0;
  // 脚本根：HOOKS_SCRIPTS_DIR（受管配置，资产库 hooks 根）优先；否则现行布局（configFile 上两级）
  const hooksDir = SCRIPTS_DIR || path.dirname(path.dirname(configFile));

  for (const rule of allRules) {
    if (!rule || typeof rule !== 'object') continue;
    // 运行时 fail-soft：单规则违规跳过 + 审计，其余规则不受影响（计划 §4.4）
    const v = validator.validateRule(rule, { hasScopeId: HOOK_SCOPE_ID !== '' });
    if (!v.valid) {
      firelog(logFile, `[unified-hook] RULE_INVALID rule=${v.rule} path=${v.path} reason=${v.reason}`);
      continue;
    }
    if (rule.enabled === false) continue;
    evaluated++;
    if (!ruleOnMatches(rule, hookEvent)) continue;
    if (!ruleAgentsMatch(rule)) continue;

    // one_shot 缺省 = 非一次性（never）；仅 v1 布尔 true / 显式 {scope} 启用
    // SEE-1333 D4 终态（Owner 裁定 2026-09-21 第五轮）：one_shot 分量直接填 env var 名，
    // 引擎直读 process.env[<name>]——无 agent/issue/run 白名单壳子（组合框架保留：单 id
    // {id} per 单 env；多 id {ids:[...]} per 各 env 值笛卡尔组合，sentinel 键=值 join('-')）。
    // 存量映射：agent→MULTICA_AGENT_NAME、issue→HOOK_ISSUE_ID、run→HOOK_RUN_SCOPE_ID
    // （入口层保证 HOOK_RUN_SCOPE_ID 缺位时回落 HOOK_SCOPE_ID；session_id 兜底由入口
    // unified-hook.sh 的 HOOK_SCOPE_ID 映射链承载，引擎不再内建壳子语义）。
    // 任一 env var 未设置/空 → fail-open：跳过规则不拦截 + WARN（var 名清单入审计）。
    let windowSrcs = null;
    if (rule.one_shot === true) windowSrcs = ['MULTICA_TASK_ID'];
    else if (rule.one_shot && typeof rule.one_shot === 'object') {
      if (Array.isArray(rule.one_shot.ids) && rule.one_shot.ids.length > 0) {
        windowSrcs = rule.one_shot.ids.map(String);
      } else {
        let src = rule.one_shot.id || rule.one_shot.scope || 'MULTICA_TASK_ID';
        // 迁移期兼容：旧 scope 名映射到对应 env var（session 并入 run 窗口源）；
        // never = 非一次性（无窗口，等效无 one_shot）
        const LEGACY_SCOPE_MAP = { issue: 'HOOK_ISSUE_ID', run: 'MULTICA_TASK_ID', session: 'MULTICA_TASK_ID' };
        if (src === 'never') {
          windowSrcs = null;
        } else {
          src = LEGACY_SCOPE_MAP[src] || src;
          windowSrcs = [String(src)];
        }
      }
    }
    let windowId = '';
    if (windowSrcs) {
      const parts = windowSrcs.map(name => process.env[name] || '');
      if (parts.some(p => !p)) {
        const missing = windowSrcs.filter(name => !process.env[name]);
        firelog(logFile, `[unified-hook] WARN one-shot window env missing rule=${rule.name} env=${windowSrcs.join('+')} missing=${missing.join('+')} -> fail-open skip（窗口锚定失败：one_shot 抑制不生效，本条 hook 可能在本 run 内重复提醒）`);
        continue;
      }
      windowId = parts.join('-');
    }
    const sentinel = windowSrcs ? checkSentinel(rule, windowId) : { skip: false };
    if (sentinel.skip) continue;

    if (rule.when && !evaluator.evaluate(rule.when)) continue;

    // 规则命中：先落 sentinel（幂等），再执行 action 数组
    writeSentinel(sentinel.key, sentinel.compat);
    firedNames.push(rule.name);

    if (Array.isArray(rule.action) && rule.action.length > 0) {
      // §SPEC-017 (fingerprint bd8072282067): deny 已定后仍要聚合后续规则文案
      // （SEE-1330 多规则 deny 全输出），但 run_script 的副作用（git fetch /
      // multica CLI 等，被拦 push 白付至多 10s）不再执行 —— 求值短路与副作用
      // 短路分层：config deny/context（纯文案）继续收集，脚本执行跳过。
      const r = evaluateActions(rule.action, payload, logFile, rule.name, hooksDir, { skipScripts: denied, sessionId });
      if (r.protocol && !scriptProtocol && !denied) scriptProtocol = r.protocol;
      if (r.denied) {
        denied = true;
        // run_script exit2 转义的 deny 携带脚本原生 stderr，不加引擎前缀（通道保真）；
        // config deny action 维持 P0 语义的引擎前缀。
        // SEE-1330 Owner 指令（2026-09-21）：多规则同时命中 deny 时，全部文案按规则顺序输出，
        // 不再首条胜出（mention-confirm + workflow 双拦场景两条文案都必须可见）。
        denyParts.push(r.scriptDeny ? r.denyMessage : '[unified-hook] ' + r.denyMessage);
      }
      if (r.exitChannel && !exitChannel) exitChannel = r.exitChannel;
      contextMessages.push(...r.contextMessages);
      if (r.modified) modified = true;
    }
  }

  const actionKind = denied ? 'deny' : scriptProtocol ? 'run_script' : modified ? 'modify' : contextMessages.length ? 'context' : 'none';
  firelog(logFile, `[unified-hook] event=${hookEvent || '<none>'} agent=${AGENT_NAME || '-'} rules=${evaluated} fired=${firedNames.length ? firedNames.join(',') : '-'} action=${actionKind}`);

  const eventName = hookEvent || 'PreToolUse';
  if (denied) {
    // M4（Owner 语义修正）：全部命中 deny 的文案按规则顺序输出 + 提醒拼入
    const parts = [...denyParts];
    if (contextMessages.length) parts.push(...contextMessages);
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: eventName,
        permissionDecision: 'deny',
        permissionDecisionReason: parts.join('\n'),
      },
    }));
    return;
  }
  if (scriptProtocol) {
    process.stdout.write(JSON.stringify(scriptProtocol));
    return;
  }
  // run_script fail-close 非 PreToolUse 通道：脚本 exit 2 + stderr 原样直通（CC 视为阻塞错误）
  if (exitChannel) {
    process.stderr.write((exitChannel.stderr || '') + '\n');
    process.exit(exitChannel.code || 2);
    return;
  }
  if (modified) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: eventName,
        permissionDecision: 'allow',
        updatedInput: payload.tool_input || {},
      },
    }));
    return;
  }
  if (contextMessages.length) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: eventName,
        additionalContext: contextMessages.join('\n'),
      },
    }));
    return;
  }
  // 无命中：不输出 → 入口层透传原 stdin
}

try {
  main();
} catch (e) {
  // 硬约束：引擎崩溃 = 全钩子失效 → fail-open（静默 + 入口错误审计行）
  try {
    firelog(resolveFirelogPath(), `[unified-hook] ERROR engine-crash err=${e && e.stack ? e.stack.split('\n')[0] : e}`);
  } catch (e2) { /* 审计失败也静默 */ }
  process.exit(0);
}
