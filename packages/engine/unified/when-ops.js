'use strict';
// when-ops.js - v2 when op tree evaluator (SEE-1330 P0, plan §3)
// Word list: 10 atomic ops (event/tool/command/file/content/used_skill/branch/
// payload/cwd/repo) + 3 combinators (all/any/not). Data sources are lazily
// evaluated and cached per payload (plan §7): zero-I/O ops first, I/O ops
// (content/run history/branch/repo+registry) only when depended upon.

const fs = require('fs');
const path = require('path');
const { execSync, execFileSync } = require('child_process');

const TASK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---- command parsing (ported from v1 engine, SEE-815/SEE-1151 semantics) ----

const KNOWN_VALUE_FLAGS = new Set([
  '--title', '--description', '--priority', '--status',
  '--assignee', '--assignee-id', '--project', '--due-date',
  '--start-date', '--attachment', '--output', '--description-file',
  '--description-stdin', '--content', '--content-stdin', '--content-file',
  '--parent', '--full-id', '--ref', '--label',
  '-p', '-t', '-d',
]);
const SHELL_OPERATORS = new Set(['&&', '||', ';', '|', '|&', '(', '{', '>', '>>', '<', '2>', '&>']);

function tokenize(str) {
  // RC-D（SEE-1530）：无引号 token 剥壳字符——shell 结构符附着词上时（`(git`、
  // `main)`、`{git`）git 词与 refspec 不再并入单 token 而漏检。引号串原样保留
  // （引号感知：内部结构字符/命令文本不参与解析）。空 token（如独立 `(`）丢弃，
  // 防止 parseCommand 把空串误当 base。
  // SEE-1829 §SPEC-024 D-1：双引号串支持 `\"` 转义（`(?:\\.|[^"\\])*`）——
  // 旧式 `"[^"]*"` 在 `"a\" # b"` 处提前闭串，把 `# b` 漏成裸 `#` token，被
  // 误当注释起点截掉后面的真实 refspec。
  const out = [];
  // 目标24：未加引号处 `\x` 为转义对（`\ ` 转义空格不切词、`git\ push` 是一个词），
  // 放在裸字符分支之前优先消费；双引号/单引号分支原样保留。
  for (let t of (String(str).match(/(?:\\.|[^\s"'\\]+|"(?:\\.|[^"\\])*"|'[^']*')+/g) || [])) {
    if (!/^['"]/.test(t)) t = t.replace(/^[({]+/, '').replace(/[)};]+$/, '');
    if (t) out.push(t);
  }
  return out;
}

function parseCommand(cmdStr) {
  const tokens = tokenize(String(cmdStr).trim());
  let baseIdx = -1;
  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=\S+$/.test(tok)) continue;
    if (SHELL_OPERATORS.has(tok)) continue;
    if (tok.startsWith('-')) continue;
    baseIdx = idx;
    break;
  }
  if (baseIdx < 0) return null;

  const base = tokens[baseIdx];
  const subcommandTokens = [];
  for (let idx = baseIdx + 1; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (SHELL_OPERATORS.has(tok)) break;
    if (tok.startsWith('-')) break;
    subcommandTokens.push(tok);
  }

  const flags = {};
  for (let idx = baseIdx + 1 + subcommandTokens.length; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (SHELL_OPERATORS.has(tok)) break;
    if (!tok.startsWith('-')) continue;
    const eqIdx = tok.indexOf('=');
    if (eqIdx > 0) {
      flags[tok.substring(0, eqIdx)] = tok.substring(eqIdx + 1).replace(/^['"]|['"]$/g, '');
    } else if (KNOWN_VALUE_FLAGS.has(tok) && idx + 1 < tokens.length && !SHELL_OPERATORS.has(tokens[idx + 1]) && !tokens[idx + 1].startsWith('-')) {
      flags[tok] = tokens[idx + 1].replace(/^['"]|['"]$/g, '');
      idx++;
    } else {
      flags[tok] = true;
    }
  }
  return { base, subcommand: subcommandTokens.join(' '), flags };
}

// 分段核心：段携带右侧边界类型 sep ∈ {'\n',';','&&','||','&','|','|&',''}（'' =
// 末段）。D-1（SEE-1530 QA）：`&`/`|`/`|&` 左侧段在 bash 子 shell 执行，其 cd 锚
// 不外溢（`cd <DF> & git push` 实际落会话 cwd）——cd 锚传递需区分子 shell 边界，
// 故分段器必须输出边界类型。
function splitShellCommandsTyped(str) {
  const segments = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  let i = 0;
  const flush = (sep) => { if (current.trim()) segments.push({ text: current.trim(), sep }); current = ''; };
  while (i < str.length) {
    const ch = str[i];
    if (inComment) {
      // 注释保留文本（供注释内隐藏的 git push 实例继续参与判定，SEE-1530 定案），
      // 但不改引号状态、不作分隔符；换行结束注释并作为命令分隔（SEE-1829 §SPEC-024）。
      if (ch === '\n') { flush('\n'); i++; inComment = false; continue; }
      current += ch;
      i++;
      continue;
    }
    if (ch === '\\' && !inSingle && i + 1 < str.length) { current += ch; i++; current += str[i]; i++; continue; }
    if (ch.charCodeAt(0) === 39 && !inDouble) { inSingle = !inSingle; current += ch; i++; continue; }
    // 修正存量笔误 `inDouble = !inSingle`（恒 true → 双引号永不闭合，后续 `;`/换行全不分段）
    if (ch.charCodeAt(0) === 34 && !inSingle) { inDouble = !inDouble; current += ch; i++; continue; }
    if (!inSingle && !inDouble) {
      // 引号外 `#`（词首/空白后）起行尾注释（shell 语义）
      const prevCh = i === 0 ? ' ' : str[i - 1];
      if (ch === '#' && (i === 0 || /[\s;|&({]/.test(prevCh))) { inComment = true; current += ch; i++; continue; }
      if (ch === '\n' || ch === ';') { flush(ch); i++; continue; }
      if ((ch === '&' && str[i + 1] === '&') || (ch === '|' && str[i + 1] === '|')) { flush(ch + str[i + 1]); i += 2; continue; }
      // RC-B（SEE-1530）：单 `&`（后台）与单 `|`（管道）同为命令分隔——不切则
      // 一段双 push 时 belt 与 push_refspec 均只见第一个（第二注册仓 push 逃逸）。
      // 重定向组合不算分隔：`&>`/`>&`/`>|` 中 & / | 紧邻 `>` 为字面量；`|&` 属
      // 管道分隔（按双字符切）。
      if (ch === '|') {
        if (str[i + 1] === '&' && str[i - 1] !== '>') { flush('|&'); i += 2; continue; }
        if (str[i - 1] === '>') { current += ch; i++; continue; }
        flush('|'); i++;
        continue;
      }
      if (ch === '&') {
        if (str[i + 1] === '>' || str[i - 1] === '>') { current += ch; i++; continue; }
        flush('&'); i++;
        continue;
      }
    }
    current += ch;
    i++;
  }
  flush('');
  return segments;
}

function splitShellCommands(str) {
  return splitShellCommandsTyped(str).map(s => s.text);
}

// 解释器属主判定（SEE-1829 §SPEC-025 / SPEC-026）：heredoc 属主命令行的最后一条
// 简单命令的 base 属于解释器名集合（可带旗标、包装词、路径形式）→ 正文按命令判定；
// 其余（cat 写文件、写 PR 正文等）正文不判。经管道/命令替换/eval/here-string 把命令
// 文本交给解释器的形态由 extractCommandChunks 统一提取判定（§SPEC-027）。
// 解释器名（SPEC-026：在 bash/sh/eval/source/. 之外补齐其它常见 shell，回归
// 套件 I 区列全钉住；含路径形式时取 basename 比对）。
const HEREDOC_READERS = new Set(['bash', 'sh', 'eval', 'source', '.', 'dash', 'zsh', 'ksh', 'mksh', 'ash', 'csh', 'tcsh', 'fish', 'rbash']);
// 包装词（路径形式按 basename 归入同名包装词）：包装词与旗标之后接解释器时正文按命令判定。
const HEREDOC_WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'timeout', 'setsid', 'nice', 'stdbuf', 'flock', 'taskset', 'ionice', 'chroot', 'runuser', 'doas', 'unshare', 'busybox', 'su']);
// SPEC-026 保留字与取反前缀：复合命令最后一段以这些词开头时跳过，继续找解释器。
const HEREDOC_RESERVED = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!']);
// `-c` 命令串与 heredoc 正文统一使用 HEREDOC_READERS 作为解释器名集合
const EMPTY_SET = new Set();
// 目标21 B 类：不带命令时自己起 shell 读标准输入的包装词（heredoc/here-string/管道正文照命令判定）
const B_STDIN_WRAPPERS = new Set(['sudo', 'su', 'runuser', 'chroot', 'unshare']);
// 目标22 C 类：包装词自身的 -c/--command/--session-command 把命令串交给 shell
const OWN_C_WRAPPERS = new Set(['su', 'runuser', 'flock']);
const OWN_C_LONG = new Set(['--command', '--session-command']);
// 包装词旗标取值口径（依 sudo --help / env --help / bash help exec,command）：
//   value* = 带必选参数值的旗标，须连同值一起跳过；noExec* = 仅查询/校验/列权限/编辑
//   而不执行命令的旗标。未列旗标按无值跳过、不吞下一词——宁可多判真，避免把解释器名误吞。
const WRAPPER_FLAG_TABLE = {
  sudo: {
    valueLong: new Set(['--close-from', '--chdir', '--group', '--host', '--prompt', '--chroot', '--role', '--type', '--command-timeout', '--other-user', '--user']),
    valueShort: new Set(['C', 'D', 'g', 'h', 'p', 'R', 'r', 't', 'T', 'U', 'u']),
    noExecLong: new Set(['--help', '--list', '--validate', '--edit', '--version', '--remove-timestamp']),
    noExecShort: new Set(['l', 'v', 'e', 'K', 'V']),
  },
  env: {
    valueLong: new Set(['--unset', '--chdir']),
    valueShort: new Set(['u', 'C']),
    noExecLong: new Set(['--help', '--version']),
    noExecShort: new Set(),
  },
  exec: {
    valueLong: new Set(), valueShort: new Set(['a']), noExecLong: new Set(), noExecShort: new Set(),
  },
  command: {
    valueLong: new Set(), valueShort: new Set(), noExecLong: new Set(), noExecShort: new Set(['v', 'V']),
  },
  nohup: {
    valueLong: new Set(), valueShort: new Set(), noExecLong: new Set(['--help', '--version']), noExecShort: new Set(),
  },
  // SPEC-026 并入包装词（旗标集合依本机 --help 实测）：
  //   timeout：-k/-s 带值，DURATION 是选项后的固定位置参数（positional）
  //   nice：-n 带值；stdbuf：-i/-o/-e 带值；setsid/time：全部无值旗标
  time: {
    valueLong: new Set(), valueShort: new Set(), noExecLong: new Set(), noExecShort: new Set(), positional: 0,
  },
  timeout: {
    valueLong: new Set(['--kill-after', '--signal']), valueShort: new Set(['k', 's']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(), positional: 1,
  },
  setsid: {
    valueLong: new Set(), valueShort: new Set(), noExecLong: new Set(['--help', '--version']), noExecShort: new Set(['h', 'V']), positional: 0,
  },
  nice: {
    valueLong: new Set(['--adjustment']), valueShort: new Set(['n']), noExecLong: new Set(['--help', '--version']), noExecShort: new Set(), positional: 0,
  },
  stdbuf: {
    valueLong: new Set(['--input', '--output', '--error']), valueShort: new Set(['i', 'o', 'e']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(), positional: 0,
  },
  // SPEC-026 清单之外的包装词（依常见 CLI 语法与本机 --help）：
  //   flock 带锁文件位置参数与 -w/-E；chroot 带新根目录位置参数；taskset -c、ionice -c/-n/-p、
  //   runuser -u/-g/-G、doas -u、su -u 等带值；unshare/busybox 直接跟命令。
  flock: {
    valueLong: new Set(['--timeout', '--conflict-exit-code']), valueShort: new Set(['w', 'E']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(), positional: 1,
  },
  taskset: {
    // 目标20：-c/--cpu-list 不带值（列表仍是位置参数）；[mask | cpu-list] 是命令前位置参数；-p/--pid 对已有进程操作不执行命令
    valueLong: new Set(), valueShort: new Set(),
    noExecLong: new Set(['--help', '--version', '--pid']), noExecShort: new Set(['p']), positional: 1,
  },
  ionice: {
    // 目标23：-p/-P/-u（--pid）只查询不执行
    valueLong: new Set(['--class', '--classdata']), valueShort: new Set(['c', 'n']),
    noExecLong: new Set(['--help', '--version', '--pid']), noExecShort: new Set(['p', 'P', 'u']), positional: 0,
  },
  chroot: {
    valueLong: new Set(['--userspec', '--groups']), valueShort: new Set(),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(), positional: 1,
  },
  runuser: {
    // 目标20：-w/-s/-c/--session-command 带值；未用 -u/--user 时用户名是命令前位置参数（positional 由属主判定按 -u 动态调整）
    valueLong: new Set(['--user', '--group', '--supp-group', '--whitelist-environment', '--shell', '--command', '--session-command']),
    valueShort: new Set(['u', 'g', 'G', 'w', 's', 'c']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(['h', 'V']), positional: 1,
  },
  doas: {
    valueLong: new Set(), valueShort: new Set(['u']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(), positional: 0,
  },
  unshare: {
    // 目标20：值可分写或 = 连写的带值旗标；其余 -m/-u/... 与 --kill-child/--mount-proc 的值只能 = 连写且可省略（不吞下一词）
    valueLong: new Set(['--root', '--wd', '--setuid', '--setgid', '--propagation', '--setgroups', '--map-user', '--map-group', '--map-users', '--map-groups', '--monotonic', '--boottime']),
    valueShort: new Set(['R', 'w', 'S', 'G']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(['h', 'V']), positional: 0,
  },
  busybox: {
    valueLong: new Set(), valueShort: new Set(), noExecLong: new Set(), noExecShort: new Set(), positional: 0,
  },
  su: {
    // 目标20：su 无 -u/--user；-w/-g/-G/-s/-c/--session-command 带值；位置参数为用户名
    valueLong: new Set(['--whitelist-environment', '--group', '--supp-group', '--shell', '--command', '--session-command']),
    valueShort: new Set(['w', 'g', 'G', 's', 'c']),
    noExecLong: new Set(['--help', '--version']), noExecShort: new Set(['h', 'V']), positional: 1,
  },
};
// /usr/bin/time 可执行文件独有 -o/-f（bash 内建关键字 time 只有 -p，二者需按是否带路径区分）
const TIME_PATH_LONG_VAL = new Set(['--output', '--format']);
const TIME_PATH_SHORT_VAL = new Set(['o', 'f']);

// 目标24：按 shell 语义整词剥引号还原（混合拼接/转义空格/词中引号逐段还原后拼接，
// 相邻多段直接相连；不做变量与命令替换展开）。规则：未加引号处 `\x` 取 x、`\<换行>`
// 删除；单引号内原样；双引号内 `\` 仅在后接 $、反引号、"、\、换行时为转义；
// $'…' 按 ANSI-C 转义；$"…" 同双引号。
function unquoteArgText(t) {
  const s = String(t || '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      const nx = s[i + 1];
      if (nx === '\n') { i += 2; continue; }
      if (nx !== undefined) { out += nx; i += 2; continue; }
      i += 1;
      continue;
    }
    if (ch === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) { out += s.slice(i + 1); break; }
      out += s.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < s.length) {
        const c = s[i];
        if (c === '\\') {
          const n = s[i + 1];
          if (n === '$' || n === '`' || n === '"' || n === '\\') { out += n; i += 2; continue; }
          if (n === '\n') { i += 2; continue; }
          out += c; i += 1;
          continue;
        }
        if (c === '"') { i++; break; }
        out += c; i++;
      }
      continue;
    }
    if (ch === '$' && s[i + 1] === "'") {
      const esc = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b' };
      i += 2;
      while (i < s.length) {
        const c = s[i];
        if (c === '\\' && i + 1 < s.length) {
          const n = s[i + 1];
          out += (n in esc) ? esc[n] : n;
          i += 2;
          continue;
        }
        if (c === "'") { i++; break; }
        out += c; i++;
      }
      continue;
    }
    if (ch === '$' && s[i + 1] === '"') {
      i += 2;
      while (i < s.length) {
        const c = s[i];
        if (c === '\\') {
          const n = s[i + 1];
          if (n === '$' || n === '`' || n === '"' || n === '\\') { out += n; i += 2; continue; }
          if (n === '\n') { i += 2; continue; }
          out += c; i += 1;
          continue;
        }
        if (c === '"') { i++; break; }
        out += c; i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stepWrapperShortFlags(spec, wrapper, tokens, k, splitBudget, extraShort) {
  const raw = tokens[k];
  for (let c = 1; c < raw.length; c++) {
    const ch = raw[c];
    if (spec.noExecShort.has(ch)) return { advance: 0, queryOnly: true };
    if (wrapper === 'env' && ch === 'S') {
      const attached = raw.slice(c + 1);
      if (splitBudget.left <= 0) return { advance: attached ? 1 : 2, queryOnly: false };
      splitBudget.left--;
      // env -S：GNU env 把参数值分词后塞回本包装词参数流（可含 VAR=VAL、旗标乃至命令名）
      const val = attached || tokens[k + 1];
      const words = val === undefined ? [] : tokenize(unquoteArgText(val));
      tokens.splice(k, attached ? 1 : 2, ...words);
      return { advance: 0, queryOnly: false };
    }
    if (spec.valueShort.has(ch) || (extraShort && extraShort.has(ch))) {
      return { advance: raw.slice(c + 1) ? 1 : 2, queryOnly: false };
    }
  }
  return { advance: 1, queryOnly: false };
}

function ownerIsInterpreter(ownerLine) {
  // 用引号/注释感知的分段器取最后一条简单命令，避免 -S "a;b" 之类引号内分隔符切断属主
  const segs = splitShellCommandsTyped(String(ownerLine || ''));
  let segText = segs.length ? segs[segs.length - 1].text : '';
  // 命令替换 `$(` 在本运算符行内未闭合时（如 `x=$(bash <<'EOF'`），heredoc 属于
  // 替换内部的命令：取最后一个未闭合 `$(` 之后的命令行判属主（已闭合赋值不动）。
  let openSub = -1;
  for (let p = 0; p + 2 < segText.length; p++) {
    if (segText[p] === '$' && segText[p + 1] === '(' && segText[p + 2] !== '(' && segText.slice(p + 2).indexOf(')') === -1) openSub = p;
  }
  if (openSub >= 0) {
    const innerSegs = splitShellCommandsTyped(segText.slice(openSub + 2));
    segText = innerSegs.length ? innerSegs[innerSegs.length - 1].text : '';
  }
  const tokens = tokenize(segText);
  let wrapper = null;
  let wrapperIsPath = false;
  let optionsEnded = false;
  let positionalLeft = 0; // 当前包装词的固定位置参数余量（timeout DURATION 等）
  let sawC = false;      // 解释器选项中已见 c（-c/簇内 c/+c）→ heredoc 被消耗为命令串
  let sawOwnC = false;   // 包装词自身 -c/--command/--session-command 已给命令串（C 类）→ heredoc 不当独立命令
  let sudoUserArg = null; // sudo -u/--user 的取值（用于与 probe10 s31「用户名为 bash 且无命令」既有钉对齐）
  let danglingValue = false; // 包装词末尾带值旗标缺值（如 sudo -u <<EOF）：包装词自身报错不执行，不启用 B 类
  let sawFlag = false;   // 解释器后已见旗标词（影响单独 - 的语义）
  const splitBudget = { left: 32 }; // env -S 展开预算上限，防畸形输入自引用死循环
  let k = 0;
  while (k < tokens.length) {
    const raw = tokens[k];
    if (/^\d*(?:>>?|<|&>|>&)$/.test(raw)) { k += 2; continue; }                 // 独立重定向符连同目标词跳过（重定向不占 argv）
    if (/^\d*(?:>>?|<|&>|>&)\S+/.test(raw)) { k++; continue; }                  // 附着目标的重定向（如 2>/dev/null）
    if (wrapper !== null && !optionsEnded && raw === '--') { optionsEnded = true; k++; continue; }
    if (!optionsEnded && /^['"]?[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) { k++; continue; }
    if (wrapper !== null && !optionsEnded && raw.length > 1 && raw[0] === '-') {
      const spec = WRAPPER_FLAG_TABLE[wrapper];
      if (OWN_C_WRAPPERS.has(wrapper)) {
        if (raw[1] === '-') { if (OWN_C_LONG.has(raw.split('=')[0])) sawOwnC = true; }
        else if (raw.slice(1).includes('c')) sawOwnC = true;
      }
      if (wrapper === 'su' && raw[1] !== '-' && raw.includes('s')) {
        const sIdx = raw.indexOf('s');
        const attached = raw.slice(sIdx + 1);
        const val = attached ? unquoteArgText(attached) : unquoteArgText(tokens[k + 1] || '');
        return HEREDOC_READERS.has(String(val).split('/').pop());             // su -s SHELL：指定 shell 执行正文
      }
      if (raw[1] === '-') {
        const eq = raw.indexOf('=');
        const name = eq > 0 ? raw.slice(0, eq) : raw;
        if (spec.noExecLong.has(name)) return false;
        if (wrapper === 'runuser' && name === '--user') positionalLeft = 0;
        if (wrapper === 'sudo' && name === '--user') sudoUserArg = eq > 0 ? unquoteArgText(raw.slice(eq + 1)) : unquoteArgText(tokens[k + 1] || '');
        if (wrapper === 'su' && name === '--shell') {
          const val = eq > 0 ? unquoteArgText(raw.slice(eq + 1)) : unquoteArgText(tokens[k + 1] || '');
          return HEREDOC_READERS.has(String(val).split('/').pop());
        }
        if (wrapper === 'env' && name === '--split-string' && splitBudget.left > 0) {
          splitBudget.left--;
          const val = eq > 0 ? raw.slice(eq + 1) : tokens[k + 1];
          const words = val === undefined ? [] : tokenize(unquoteArgText(val));
          tokens.splice(k, eq > 0 ? 1 : 2, ...words);
          continue;
        }
        const longVal = spec.valueLong.has(name) || (wrapper === 'time' && wrapperIsPath && TIME_PATH_LONG_VAL.has(name));
        if (longVal && eq === -1 && k + 1 >= tokens.length) danglingValue = true;
        k += (longVal && eq === -1) ? 2 : 1;
        continue;
      }
      const extraShort = wrapper === 'time' && wrapperIsPath ? TIME_PATH_SHORT_VAL : EMPTY_SET;
      if (wrapper === 'runuser' && raw.slice(1).includes('u')) positionalLeft = 0;
      if (wrapper === 'sudo') {
        for (let q = 1; q < raw.length; q++) {
          if (spec.valueShort.has(raw[q])) {
            if (raw[q] === 'u') sudoUserArg = unquoteArgText(raw.slice(q + 1) || tokens[k + 1] || '');
            break;
          }
        }
      }
      const step = stepWrapperShortFlags(spec, wrapper, tokens, k, splitBudget, extraShort);
      if (step.advance === 2 && k + 1 >= tokens.length) danglingValue = true;
      if (step.queryOnly) return false;
      k += step.advance;
      continue;
    }
    if (wrapper !== null && !optionsEnded && raw === '-' && (wrapper === 'env' || wrapper === 'su' || wrapper === 'runuser')) { k++; continue; }
    const w = stripTokenQuotes(raw);
    if (HEREDOC_RESERVED.has(w)) { k++; continue; }                             // SPEC-026 保留字/取反前缀（if/then/do/! 等）
    const wBase = w.split('/').pop();                                           // 包装词与解释器都按 basename（路径形式）
    if (HEREDOC_WRAPPERS.has(wBase)) {
      wrapper = wBase;
      wrapperIsPath = w.includes('/');
      optionsEnded = false;
      const wrapperSpec = WRAPPER_FLAG_TABLE[wrapper];
      positionalLeft = wrapperSpec && wrapperSpec.positional ? 1 : 0;           // timeout 的 DURATION 位置参数
      k++;
      continue;
    }
    if (wrapper !== null && positionalLeft > 0 && !raw.startsWith('-')) {
      positionalLeft--;                                                         // timeout：选项后的第一个词是时长而非命令
      k++;
      continue;
    }
    if (wrapper === null && !optionsEnded && raw.startsWith('-') && raw.length > 1) {
      sawFlag = true;                                                          // 解释器自身旗标（非包装词旗标）
      if (!raw.startsWith('--')) {
        for (let q = 1; q < raw.length; q++) {
          if (raw[q] === 'c') { sawC = true; break; }
        }
      }
      k++;
      continue;
    }
    if (HEREDOC_READERS.has(wBase)) {
      // base ∈ 解释器集合：扫余下词确定 heredoc 是否被执行
      if (sawC) return false;                                                  // -c 已消耗 heredoc 为命令串
      let endedPost = false;
      let sawFlagPost = false;
      for (let m = k + 1; m < tokens.length; m++) {
        if (endedPost) return false;                                           // -- 后首词是脚本文件名
        if (tokens[m] === '--') { endedPost = true; continue; }
        if (tokens[m] === '-') return !sawFlagPost;                            // 首位选项位：读 stdin → true；非首位：被消费 → false
        if (tokens[m] === '+') continue;                                        // 单独 +：跳过，继续扫
        if (tokens[m].length >= 2 && (tokens[m][0] === '-' || tokens[m][0] === '+') &&
            tokens[m][1] !== '-' && tokens[m][1] !== '+' &&
            tokens[m].slice(1).indexOf('c') >= 0) return false;                 // 短簇含 c：heredoc 为命令串参数
        sawFlagPost = true;
      }
      return true;                                                             // 无截流词：解释器读 stdin（heredoc body）
    }
    return false;
  }
  if (B_STDIN_WRAPPERS.has(wrapper) && !sawOwnC && !danglingValue) {
    if (wrapper === 'chroot' && positionalLeft > 0) return false;               // chroot 需 <新根目录> 位置参数已给出
    if (wrapper === 'sudo' && sudoUserArg !== null && HEREDOC_READERS.has(String(sudoUserArg).split('/').pop())) return false; // 用户名为解释器名的歧义形态保留既有钉
    return true;                                                                // B 类：不带命令自己起 shell 读 stdin（heredoc 正文执行）
  }
  return false;
}

// 目标31：here-string 词后 token 按 shell 规则分类，判定解释器是否还读 stdin。
//   未引号 # 起注释；输出重定向（> >> 2> 1> &> 2>&1 及附着目标）连同目标词跳过；
//   输入重定向（< 0< 及附着目标）覆盖 stdin → 正文不判（真实不执行）；
//   非 -s 时位置词是脚本文件名 → 正文不判；有 -s 时位置词是 $0 等 → 正文照判；
//   分隔符（; | & && || ( )）结束本命令，其后词与本命令无关。
function hereStringRestSuppresses(restText, ownerHasStdinMode) {
  const words = [];
  let i = 0;
  while (i < restText.length) {
    if (/\s/.test(restText[i])) { i++; continue; }
    let w = '';
    let q1 = false;
    let q2 = false;
    let boundary = false;
    while (i < restText.length) {
      const ch = restText[i];
      if (ch === '\\' && !q1 && i + 1 < restText.length) { w += restText[i + 1]; i += 2; continue; }
      if (ch === "'" && !q2) { q1 = !q1; i++; continue; }
      if (ch === '"' && !q1) { q2 = !q2; i++; continue; }
      if (!q1 && !q2) {
        if (/\s/.test(ch)) break;
        if (ch === ';' || ch === '|' || ch === '(' || ch === ')') {
          if (!w) { words.push(ch); i++; }
          boundary = true;
          break;
        }
        if (ch === '&') {
          if (!w) {
            if (restText[i + 1] === '>') { words.push('&>'); i += 2; }
            else if (restText[i + 1] === '&') { words.push('&&'); i += 2; }
            else { words.push('&'); i++; }
            boundary = true;
            break;
          }
          if (w.endsWith('>')) { w += ch; i++; continue; }                         // 2>&1：fd 复制目标是本词的一部分
          boundary = true;
          break;
        }
      }
      w += ch;
      i++;
    }
    if (w) words.push(w);
    if (boundary) break;
  }
  let k = 0;
  let sawDashDash = false;
  while (k < words.length) {
    const w = words[k];
    if (w === '#' || w.startsWith('#')) return false;                            // 注释：不影响判定
    let m = w.match(/^(\d*)(>>|&>|>)(.*)$/);
    if (m) {                                                                     // 输出重定向：连同目标词跳过
      k++;                                                                       // 先跳过重定向词本身
      if (!m[3]) k++;                                                            // 目标是独立词时再跳过目标词
      continue;
    }
    m = w.match(/^(\d*)<(.*)$/);
    if (m) return true;                                                          // 输入重定向：stdin 来自文件，here-string 不读
    if (w === ';' || w === '|' || w === '&' || w === '&&' || w === '||' || w === '(' || w === ')') return false; // 本命令结束
    if (w === '--' && !sawDashDash) { sawDashDash = true; k++; continue; }
    if (!sawDashDash && w.startsWith('-')) { k++; continue; }                    // 选项
    if (ownerHasStdinMode) { k++; continue; }                                    // -s：位置词是 $0 等，正文照判
    return true;                                                                 // 脚本文件名：不读 stdin
  }
  return false;
}

// heredoc 感知预扫描（SEE-1829 §SPEC-025）：
//   - 按 shell 语义定位每个 heredoc（<< / <<-，定界符可带引号；整行等于定界符
//     结束；<<- 忽略行首制表符；未闭合 = 到命令末尾；一条命令多个 heredoc 逐个处理；
//     ≥3 个连续 `<` 为 here-string，维持不判）；
//   - 正文区域在返回文本中以空格占位（保留换行分段结构）——正文不当命令；
//   - 属主为解释器（bash/sh/eval/source/.）的正文文本作为代码组返回，参与判定。
function extractHeredocs(rawCmd) {
  const s = String(rawCmd || '');
  const codeBodies = [];
  const dataBodies = [];
  const out = s.split('');
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  let pendingOps = null; // 同一运算符行上已登记、待行尾统一分配正文的 heredoc 集合
  while (i < s.length) {
    const ch = s[i];
    if (inComment) { if (ch === '\n') { inComment = false; } i++; continue; }
    if (ch === '\\' && !inSingle && i + 1 < s.length) { i += 2; continue; }
    if (ch === '#' && !inSingle && !inDouble && (i === 0 || /[\s;|&({]/.test(s[i - 1]))) { inComment = true; i++; continue; }
    if (ch === "'" && !inDouble) { inSingle = !inSingle; i++; continue; }
    if (ch === '"' && !inSingle) { inDouble = !inDouble; i++; continue; }
    if (!inSingle && !inDouble && !inComment) {
      // 算术展开 $(( )) / 算术命令 (( )) / legacy $[ ]：其中 << 是左移运算，
      // 不是 heredoc（SEE-1829 第二次退回目标1）。区域内字符原样保留、不判
      // heredoc；未闭合 = 命令到末尾是语法错误、后续不会执行，整段吞掉与
      // shell 行为一致。
      if (ch === '$' && s[i + 1] === '(' && s[i + 2] === '(') {
        let depth = 1;
        let k = i + 3;
        while (k < s.length && depth > 0) {
          if (s[k] === '(' && s[k + 1] === '(') { depth++; k += 2; continue; }
          if (s[k] === ')' && s[k + 1] === ')') { depth--; k += 2; continue; }
          k++;
        }
        i = k;
        continue;
      }
      if (ch === '(' && s[i + 1] === '(') {
        let depth = 1;
        let k = i + 2;
        while (k < s.length && depth > 0) {
          if (s[k] === '(' && s[k + 1] === '(') { depth++; k += 2; continue; }
          if (s[k] === ')' && s[k + 1] === ')') { depth--; k += 2; continue; }
          k++;
        }
        i = k;
        continue;
      }
      if (ch === '$' && s[i + 1] === '[') {
        let depth = 1;
        let k = i + 2;
        while (k < s.length && depth > 0) {
          if (s[k] === '[') { depth++; k++; continue; }
          if (s[k] === ']') { depth--; k++; continue; }
          k++;
        }
        i = k;
        continue;
      }
    }
    if (!inSingle && !inDouble && ch === '<' && s[i + 1] === '<') {
      let j = i;
      while (s[j] === '<') j++;
      if (j - i >= 3) {
        // here-string（§SPEC-027）：交给解释器的字面命令串按脚本判定；其余仍清空不判
        let wStart = j;
        while (s[wStart] === ' ' || s[wStart] === '\t') wStart++;
        const wEnd = shellWordEnd(s, wStart);
        for (let k = i; k < wEnd; k++) if (out[k] !== '\n') out[k] = ' ';
        if (wEnd > wStart) {
          const lastNlH = s.lastIndexOf('\n', i - 1);
          const ownerTextH = s.slice(lastNlH === -1 ? 0 : lastNlH + 1, i);
          // 目标31：here-string 词后 token 按 shell 规则分类（注释/输出重定向不影响
          // 判定；输入重定向覆盖 stdin、无 -s 时的位置词是脚本文件名 → 正文不判；
          // -s 时位置词是 $0 → 正文照判；分隔符结束本命令）。
          const lineEndH = s.indexOf('\n', wEnd) === -1 ? s.length : s.indexOf('\n', wEnd);
          const restTextH = s.slice(wEnd, lineEndH);
          const ownerTokensH = tokenize(ownerTextH);
          const hasStdinModeH = ownerTokensH.some(t => /^-[A-Za-z]*s/.test(t));
          if (ownerIsInterpreter(ownerTextH) && !hereStringRestSuppresses(restTextH, hasStdinModeH)) {
            const word = unquoteArgText(s.slice(wStart, wEnd));
            if (word.trim()) codeBodies.push(word);
          }
        }
        i = wEnd;
        continue;
      }
      const op = parseHeredocOperator(s, i);
      if (!op.delim) { out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
      // 同一运算符行可声明多个 heredoc：先登记本运算符（各自取属主，行内管道/
      // 分号分隔时属主可不同），主扫描带着引号/注释状态走完本行，行尾统一按
      // 声明顺序分配正文。运算符本身就地清空，定界符之后的活命令保留参与判定。
      const lastNl = s.lastIndexOf('\n', i - 1);
      op.isCode = ownerIsInterpreter(s.slice(lastNl === -1 ? 0 : lastNl + 1, i));
      if (!pendingOps) {
        const nl = s.indexOf('\n', i);
        pendingOps = { ops: [], lineStart: lastNl === -1 ? 0 : lastNl + 1, lineEnd: nl === -1 ? s.length : nl, lineText: s.slice(lastNl === -1 ? 0 : lastNl + 1, nl === -1 ? s.length : nl) };
      }
      op.start = i;
      pendingOps.ops.push(op);
      for (let k = i; k < op.dEnd; k++) if (out[k] !== '\n') out[k] = ' ';
      i = op.dEnd;
      continue;
    }
    if (pendingOps && i >= pendingOps.lineEnd) {
      i = assignHeredocBodies(s, out, pendingOps, codeBodies, dataBodies);
      pendingOps = null;
      continue;
    }
    i++;
  }
  if (pendingOps) assignHeredocBodies(s, out, pendingOps, codeBodies, dataBodies);
  return { text: out.join(''), codeBodies, dataBodies };
}

// 解析 `<<[-]定界符词`（调用方已保证 i 处是恰好两个 `<`）：返回定界符词与词尾
// 位置；delim 为空表示裸 `<<`（无定界符词）。定界符按 shell 词法扫描：空白与
// ;|&()<> 仅在引号外终止定界符（引号内空格/元字符属于定界符本身，如 <<"EOF
// END"）；反斜杠在引号外转义任意下一字符（含空格）、在双引号内仅转义 $ ` " \
// 换行；$' 与 $" 是 ANSI-C/locale 引号前缀，$ 本身不入定界符；只做引号去除、
// 不做参数展开（与 shell 定界符一致）。
function parseHeredocOperator(s, i) {
  const hasDash = s[i + 2] === '-';
  let d = hasDash ? i + 3 : i + 2;
  while (s[d] === ' ' || s[d] === '\t') d++;
  let delim = '';
  let q = '';
  while (d < s.length) {
    const c = s[d];
    if (q === "'") {
      if (c === "'") { q = ''; d++; continue; }
      delim += c; d++; continue;
    }
    if (q === '"') {
      if (c === '"') { q = ''; d++; continue; }
      if (c === '\\' && d + 1 < s.length && /["\\$`\n]/.test(s[d + 1])) {
        if (s[d + 1] !== '\n') delim += s[d + 1];
        d += 2; continue;
      }
      delim += c; d++; continue;
    }
    if (/[\s;|&()<>]/.test(c)) break;
    if (c === '\\') {
      if (d + 1 < s.length) {
        if (s[d + 1] !== '\n') delim += s[d + 1];
        d += 2;
      } else {
        d++;
      }
      continue;
    }
    if (c === '$' && (s[d + 1] === "'" || s[d + 1] === '"')) { q = s[d + 1]; d += 2; continue; }
    if (c === "'" || c === '"') { q = c; d++; continue; }
    delim += c; d++;
  }
  return { delim, dEnd: d, hasDash };
}

// 按声明顺序为同一运算符行上的各 heredoc 分配正文（shell 语义：正文 k 从上一
// 正文的定界符行之后开始，到整行等于其定界符的行结束；<<- 只忽略行首制表符）。
// 属主为解释器的运算符，其正文按代码判定；写文件属主正文整体清空、不参与判定。
// 返回主扫描恢复位置（最后一个定界符行之后）。
function assignHeredocBodies(s, out, pending, codeBodies, dataBodies) {
  let bodyStart = pending.lineEnd < s.length ? pending.lineEnd + 1 : s.length;
  for (const op of pending.ops) {
    let p = bodyStart;
    let bodyEnd = s.length;
    let delimLineEnd = s.length;
    while (p < s.length) {
      let nl = s.indexOf('\n', p);
      if (nl === -1) nl = s.length;
      let line = s.slice(p, nl);
      if (op.hasDash) line = line.replace(/^\t+/, '');
      if (line === op.delim) { bodyEnd = p; delimLineEnd = nl; break; }
      if (nl >= s.length) { bodyEnd = s.length; delimLineEnd = s.length; break; }
      p = nl + 1;
    }
    for (let k = bodyStart; k < delimLineEnd; k++) if (out[k] !== '\n') out[k] = ' ';
    if (dataBodies && !op.isCode) dataBodies.push(s.slice(bodyStart, bodyEnd));
    if (op.isCode || opFeedsPipeInterpreter(pending.lineText, op.start - pending.lineStart)) {
      const body = s.slice(bodyStart, bodyEnd);
      if (body.trim()) codeBodies.push(body);
    }
    bodyStart = delimLineEnd < s.length ? delimLineEnd + 1 : s.length;
  }
  return bodyStart;
}

// 解释器正文递归深度上限：真实脚本远达不到；触顶按旧口径逐行拆分兜底（保守
// 方向 = 可能多判，不漏）。
// 跳过引号/反斜杠转义的 shell 词尾部位置（用于 here-string 词的完整截取）
function shellWordEnd(s, from) {
  let k = from;
  let q = '';
  while (k < s.length) {
    const c = s[k];
    if (q) {
      if (c === q) { q = ''; k++; continue; }
      if (c === '\\' && q === '"' && k + 1 < s.length) { k += 2; continue; }
      k++;
      continue;
    }
    if (c === '\\' && k + 1 < s.length) { k += 2; continue; }
    if (c === "'" || c === '"') { q = c; k++; continue; }
    if (/\s/.test(c) || /[;|&<>(){}]/.test(c)) break;
    k++;
  }
  return k;
}

// 运算符行右侧经 `|` 管道把文本交给解释器（可带包装）时返回 true
function opFeedsPipeInterpreter(lineText, relPos) {
  const segs = splitShellCommandsTyped(String(lineText || ''));
  const offsets = [];
  let cursor = 0;
  for (const sg of segs) {
    const at = lineText.indexOf(sg.text, cursor);
    offsets.push(at === -1 ? cursor : at);
    cursor = (at === -1 ? cursor : at) + sg.text.length;
  }
  let sIdx = 0;
  for (let m = 0; m < offsets.length; m++) {
    if (relPos >= offsets[m]) sIdx = m;
  }
  let cur = sIdx;
  while (cur + 1 < segs.length && (segs[cur].sep === '|' || segs[cur].sep === '|&')) {
    const nextText = segs[cur + 1].text;
    if (ownerIsInterpreter(nextText)) return !nextText.includes('<<');
    cur++;
  }
  return false;
}

// 提取一行内 echo / printf 产出的文本；其它命令（如 curl）不提取，避免把网络/外部文本当命令。
// 目标32：printf 按真实语义——先跳过 --；-v 把输出写进变量（stdout 为空，不产文本）；
// %s 按顺序用参数替换、参数多于占位符时格式从头复用、不足时占位符按空串；
// 格式无 % 时输出格式本身。
function printfFormatText(fmt, rest) {
  let out = '';
  let a = 0;
  for (;;) {
    let used = 0;
    let res = '';
    let last = 0;
    let qi = fmt.indexOf('%', last);
    while (qi !== -1) {
      if (fmt.slice(qi, qi + 2) === '%%') { res += fmt.slice(last, qi + 1); last = qi + 2; qi = fmt.indexOf('%', last); continue; }
      if (fmt[qi + 1] === 's') {
        res += fmt.slice(last, qi) + (a < rest.length ? rest[a] : '');
        a++; used++;
        last = qi + 2;
        qi = fmt.indexOf('%', last);
        continue;
      }
      res += fmt.slice(last, qi + 2);                                          // 其它转换符原样保留
      last = qi + 2;
      qi = fmt.indexOf('%', last);
    }
    res += fmt.slice(last);
    out += res;
    if (a >= rest.length || used === 0) break;
  }
  return out;
}

function extractEchoPrintfText(segText) {
  const tokens = tokenize(String(segText || '').trim());
  let k = 0;
  while (k < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[k])) k++;
  let head = tokens[k];
  if ((head === 'command' || head === 'exec') && tokens[k + 1] === 'printf') { k++; head = 'printf'; }
  if (head !== 'echo' && head !== 'printf') return '';
  let args = tokens.slice(k + 1).map(unquoteArgText);
  if (head === 'echo') return args.join(' ').replace(/\\n/g, '\n');
  let idx = 0;
  if (args[idx] === '--') idx++;
  if (args[idx] === '-v') return '';                                            // -v VAR：写变量，stdout 为空
  const fmt = args[idx];
  if (fmt === undefined) return '';
  const rest = args.slice(idx + 1);
  if (!/%/.test(fmt)) return fmt.replace(/\\n/g, '\n');                         // 无 %：输出即格式串本身
  return printfFormatText(fmt, rest).replace(/\\n/g, '\n');                     // %s 占位替换 + 格式复用
}

// 按声明顺序跳过一行 heredoc 的正文与定界符行，返回最后定界符行之后的位置
function skipLineBodies(s, lineEnd, ops) {
  let p = lineEnd < s.length ? lineEnd + 1 : s.length;
  for (const op of ops) {
    while (p < s.length) {
      const nl = s.indexOf('\n', p);
      const e = nl === -1 ? s.length : nl;
      let line = s.slice(p, e);
      if (op.hasDash) line = line.replace(/^\t+/, '');
      p = e < s.length ? e + 1 : s.length;
      if (line === op.delim) break;
    }
  }
  return p;
}

function skipParensOnly(s, openIdx) {
  let d = 1;
  let k = openIdx + 1;
  while (k < s.length && d > 0) {
    if (s[k] === '(') d++;
    else if (s[k] === ')') d--;
    k++;
  }
  return k;
}

// 从 `(` 起找匹配 `)` 之后的位置：引号与 heredoc 正文里的括号、引号不干扰配对
function findCmdSubEnd(s, openIdx) {
  let depth = 1;
  let inSingle = false, inDouble = false, inComment = false;
  let pending = null;
  let i = openIdx + 1;
  while (i < s.length && depth > 0) {
    if (pending && i >= pending.lineEnd) { i = skipLineBodies(s, pending.lineEnd, pending.list); pending = null; continue; }
    const c = s[i];
    if (inComment) { if (c === '\n') inComment = false; i++; continue; }
    if (c === '\\' && !inSingle && i + 1 < s.length) { i += 2; continue; }
    if (c === "'" && !inDouble) { inSingle = !inSingle; i++; continue; }
    if (c === '"' && !inSingle) { inDouble = !inDouble; i++; continue; }
    if (!inSingle && !inDouble) {
      if (c === '#' && (i === 0 || /[\s;|&(]/.test(s[i - 1]))) { inComment = true; i++; continue; }
      if (c === '<' && s[i + 1] === '<') {
        let j = i;
        while (s[j] === '<') j++;
        if (j - i >= 3) {
          let w = j;
          while (s[w] === ' ' || s[w] === '\t') w++;
          i = shellWordEnd(s, w);
          continue;
        }
        const op = parseHeredocOperator(s, i);
        if (!op.delim) { i += 2; continue; }
        if (!pending) { const n = s.indexOf('\n', i); pending = { list: [], lineEnd: n === -1 ? s.length : n }; }
        pending.list.push(op);
        i = op.dEnd;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) return i + 1; }
    }
    i++;
  }
  return s.length;
}

// 收集文本里的 $(...) 与反引号命令替换内部文本，以及 <(...) / >(...) 进程替换内部文本。
// 算术展开 $((...)) 与单引号内的 $(...) 原样跳过。
function collectSubstitutions(text) {
  const cmdSubs = [];
  const procSubs = [];
  let i = 0, inSingle = false, inDouble = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && !inSingle && i + 1 < text.length) { i += 2; continue; }
    if (ch === "'" && !inDouble) { inSingle = !inSingle; i++; continue; }
    if (ch === '"' && !inSingle) { inDouble = !inDouble; i++; continue; }
    if (!inSingle && ch === '`') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '`') break;
        j++;
      }
      if (j < text.length) { cmdSubs.push(text.slice(i + 1, j)); i = j + 1; continue; }
      i++;
      continue;
    }
    if (!inSingle && ch === '$' && text[i + 1] === '(') {
      if (text[i + 2] === '(') { i = skipParensOnly(text, i + 1); continue; }
      const end = findCmdSubEnd(text, i + 1);
      if (end > i + 1) { cmdSubs.push(text.slice(i + 2, end - 1)); i = end; continue; }
    }
    if (!inSingle && (ch === '<' || ch === '>') && text[i + 1] === '(') {
      const end = findCmdSubEnd(text, i + 1);
      if (end > i + 1) { procSubs.push(text.slice(i + 2, end - 1)); i = end; continue; }
    }
    i++;
  }
  return { cmdSubs, procSubs };
}

// 命令内部生产者（cat/tee 的 heredoc 正文、echo/printf 字面参数）产出的文本：喂给 eval / bash -c 时再执行
function producedScriptText(innerCmd) {
  const { text, dataBodies } = extractHeredocs(innerCmd);
  const parts = (dataBodies || []).slice();
  for (const seg of splitShellCommandsTyped(text)) {
    const t = extractEchoPrintfText(seg.text);
    if (t) parts.push(t);
  }
  return parts.join('\n');
}

function isCommandPosToken(tokens, i) {
  for (let p = 0; p < i; p++) {
    const t = tokens[p];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || t.startsWith('-')) continue;
    const w = stripTokenQuotes(t);
    if (HEREDOC_WRAPPERS.has(w) || HEREDOC_RESERVED.has(w)) continue;
    return false;
  }
  return true;
}

// 提取段内解释器 -c 命令串与 eval 参数里的命令脚本，写入 out 数组
function findShellDashCArg(tokens, startIdx) {
  let sawC = false;
  for (let j = startIdx + 1; j < tokens.length; ) {
    const t = tokens[j];
    if (t === '--') {
      // 已见 c：-- 之后第一个词是命令串（不论形似），其后都是位置参数；
      // 未见 c：-- 之后都是位置参数（-c 是脚本文件名），无命令串。
      return sawC && j + 1 < tokens.length ? unquoteArgText(tokens[j + 1]) : '';
    }
    if (t === '-') {
      // 已见 c：单独 - 只跳过这一个，紧随的词是命令串（不论形似）；
      // 未见 c：其后都是位置参数（-c 是脚本文件名），无命令串。
      return sawC && j + 1 < tokens.length ? unquoteArgText(tokens[j + 1]) : '';
    }
    if (t === '+') { j += 1; continue; }                                       // 单独 +：跳过，选项扫描继续
    if (!t.startsWith('-') && !t.startsWith('+')) {
      return sawC ? unquoteArgText(t) : '';                                    // 首个非选项词
    }
    if (t.startsWith('--')) {
      if (t === '--init-file' || t === '--rcfile') j += 2;
      else j += 1;
      continue;
    }
    let advance = 1;
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (ch === 'c') { sawC = true; continue; }
      if (ch === 'o' || ch === 'O') {
        advance = t.slice(k + 1) ? 1 : 2;
        break;
      }
    }
    j += advance;
  }
  return '';
}

// 目标22 C 类：提取 su/runuser/flock 自身 -c/--command/--session-command 的命令串参数。
// 目标27/29 撤回后：强推旗标恢复无条件判真（无来源标记、无 force 特权通道）；
// su/runuser（特权换用户）与 --command=VALUE 附加长项的值后尾词（用户名/参数位）
// 按宁可多拦方向并入候选拼接。flock -c 短形式值后的尾词使 flock 用法报错
// （rc=64、命令不执行，probe21 GT 实证）→ 不产候选。
function findWrapperOwnCArgs(tokens, startIdx, wrapperName) {
  const spec = WRAPPER_FLAG_TABLE[wrapperName];
  const out = [];
  if (!spec) return out;
  let positionalLeft = spec.positional || 0;
  const emitPriv = (value, j2) => {
    const trailing = [];
    let p = j2;
    while (p < tokens.length && tokens[p] !== '--' && !tokens[p].startsWith('-')) { trailing.push(unquoteArgText(tokens[p])); p += 1; }
    out.push(value);
    if (trailing.length) out.push([value].concat(trailing).join(' '));
    return out;
  };
  const trailingWordAfter = (j2) => j2 < tokens.length && tokens[j2] !== '--' && !tokens[j2].startsWith('-');
  for (let j = startIdx + 1; j < tokens.length; ) {
    const t = tokens[j];
    if (t === '--') break;
    if (t === '-') { j += 1; continue; }
    if (!t.startsWith('-')) {
      if (positionalLeft > 0) { positionalLeft--; j += 1; continue; }
      break;                                                                   // 包装词后的命令词：其后的 -c 不再属包装词
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = eq > 0 ? t.slice(0, eq) : t;
      if (OWN_C_LONG.has(name)) {
        if (eq > 0) return emitPriv(unquoteArgText(t.slice(eq + 1)), j + 1);
        if (j + 1 < tokens.length) out.push(unquoteArgText(tokens[j + 1]));
        j += 2;
        // --session-command/--command 后仍紧跟非选项词时一并收集（如命令串位置与值位置交错写法）
        while (j < tokens.length && !tokens[j].startsWith('-')) { out.push(unquoteArgText(tokens[j])); j += 1; }
        return out;
      }
      if (wrapperName === 'runuser' && name === '--user') positionalLeft = 0;
      j += (spec.valueLong.has(name) && eq === -1) ? 2 : 1;
      continue;
    }
    let advance = 1;
    let consumed = false;
    for (let q = 1; q < t.length; q++) {
      const ch = t[q];
      if (ch === 'c') {
        const attached = t.slice(q + 1);
        const value = attached ? unquoteArgText(attached) : (j + 1 < tokens.length ? unquoteArgText(tokens[j + 1]) : '');
        if (wrapperName === 'flock' && trailingWordAfter(attached ? j + 1 : j + 2)) return [];
        if (wrapperName === 'su' || wrapperName === 'runuser') return emitPriv(value, attached ? j + 1 : j + 2);
        out.push(value);
        return out;
      }
      if (spec.valueShort.has(ch)) {
        if (wrapperName === 'runuser' && ch === 'u') positionalLeft = 0;
        advance = t.slice(q + 1) ? 1 : 2;
        consumed = true;
        break;
      }
    }
    j += consumed ? advance : 1;
  }
  return out;
}

function extractDashCAndEval(segText, out) {
  const tokens = tokenize(String(segText || '').trim());
  for (let i = 0; i < tokens.length; i++) {
    const rawT = tokens[i];
    const w = stripTokenQuotes(rawT);
    if (!w || /\s/.test(w)) continue;
    const base = w.split('/').pop();
    if (HEREDOC_READERS.has(base)) {
      const dashCArg = findShellDashCArg(tokens, i);
      if (dashCArg && dashCArg.length) {
        out.push(dashCArg);
        for (const inSub of collectSubstitutions(dashCArg).cmdSubs) out.push(producedScriptText(inSub));
      }
    }
    if (OWN_C_WRAPPERS.has(base) && isCommandPosToken(tokens, i)) {
      for (const ownCArg of findWrapperOwnCArgs(tokens, i, base)) {
        if (ownCArg && ownCArg.length) {
          out.push(ownCArg);
          for (const inSub of collectSubstitutions(ownCArg).cmdSubs) out.push(producedScriptText(inSub));
        }
      }
    }
    if (rawT === 'eval' && isCommandPosToken(tokens, i)) {
      const args = tokens.slice(i + 1).map(unquoteArgText);
      if (args.length) {
        const joined = args.join(' ');
        out.push(joined);
        for (const inner of collectSubstitutions(joined).cmdSubs) out.push(producedScriptText(inner));
      }
    }
  }
}

const MAX_HEREDOC_BODY_DEPTH = 16;

function extractCommandChunks(rawCmd, depth, emitNest) {
  const commands = [];
  if (!rawCmd) return commands;
  // 组内段保留自身 sep；组尾以 carry（';'）衔接下一组——heredoc 管道/nested 提取
  // 与外层段之间无真实 shell 边界，取沿用链（既有行为，不扩面）。
  const pushGroup = (segs) => {
    for (let i = 0; i < segs.length; i++) {
      commands.push({ text: segs[i].text, sep: i + 1 < segs.length ? segs[i].sep : ';' });
    }
  };
  // SEE-1829 §SPEC-025：heredoc 按 shell 语义解析——正文不当命令（写文件/写
  // 正文正文不判），EOF 之后的内容照常参与判定，解释器属主正文按完整管线递归
  // 判定；定界符/<<-/$'…'/未闭合/同行多 heredoc 同 shell。既有 `cat <<X` 接
  // 既有 cat <<X 接非解释器命令的管道形态不变；命令文本形态由下方 §SPEC-027 段落提取。
  // 命令替换与间接形态已由 Owner 2026-12-31 23:15 裁决并入本判定面。
  // §SPEC-025/026：heredoc 正文不当命令、结束之后照常判定、解释器属主正文按
  // 完整管线递归判定；§SPEC-027：命令行里字面可见且会被解释器执行的命令文本
  // （bash -c 各旗标形式、eval 参数、管道右侧解释器、here-string、$(...) 与
  // 反引号命令替换、进程替换）统一递归提取；只写文件的正文与纯文本不当命令。
  const { text: stripped, codeBodies } = extractHeredocs(rawCmd);
  const scripts = [];
  const subs = collectSubstitutions(stripped);
  for (const inner of subs.cmdSubs) scripts.push(inner);
  for (const inner of subs.procSubs) {
    scripts.push(inner);
    scripts.push(producedScriptText(inner));
  }
  const segs = splitShellCommandsTyped(stripped);
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    extractDashCAndEval(seg.text, scripts);
    if ((seg.sep === '|' || seg.sep === '|&') && i + 1 < segs.length && ownerIsInterpreter(segs[i + 1].text)) {
      scripts.push(extractEchoPrintfText(seg.text));
      for (const inner of collectSubstitutions(seg.text).procSubs) scripts.push(producedScriptText(inner));
    }
  }
  for (const body of codeBodies) scripts.push(body);
  for (const sc of scripts) {
    if (!sc || !sc.trim()) continue;
    // 每段提取出的命令脚本包在独立 nest 组内（可重入栈支撑多层嵌套，cd 不外溢）
    commands.push({ nest: 'in' });
    if (depth < MAX_HEREDOC_BODY_DEPTH) {
      for (const c of extractCommandChunks(sc, depth + 1, true)) commands.push(c);
    } else {
      pushGroup(splitShellCommandsTyped(sc));
    }
    commands.push({ nest: 'out' });
  }
  if (stripped.trim()) {
    pushGroup(splitShellCommandsTyped(stripped));
  }
  return commands;
}

function extractCommandsWithSeps(rawCmd) {
  return extractCommandChunks(rawCmd, 0, true);
}

function extractCommands(rawCmd) {
  // nest 标记条目（{nest:'in'|'out'}）无 text，wrapper 契约仍为 strings——过滤后再映射
  return extractCommandsWithSeps(rawCmd)
    .filter(s => typeof s.text === 'string')
    .map(s => s.text);
}

// 引号感知的括号事件切分（R-A/O-5，SEE-1530 复验）：按出现顺序返回
// [{ text, paren: '(' | ')' | null }]，供子 shell 组状态机使用。转义括号与
// `$(` 命令替换的命令文本由上游 extractCommandChunks 单独提取成 nest 组，此处不产生子 shell 组事件。
// startDepth：跨段累积括号深度——组可跨分段闭合（`(cd DF && push` + `… )`），
// 「多余 ')'」判据必须以累积深度计，否则跨段平衡组被误判不平衡（保守化误伤）。
function splitParenPieces(text, startDepth) {
  const s = String(text || '');
  const parts = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  let depth = startDepth || 0;
  let unbalanced = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (inComment) {
      if (ch === '\n') { inComment = false; }
      current += ch;
      i++;
      continue;
    }
    if (ch === '\\' && !inSingle && i + 1 < s.length) { current += ch; i++; current += s[i]; i++; continue; }
    if (ch.charCodeAt(0) === 39 && !inDouble) { inSingle = !inSingle; current += ch; i++; continue; }
    if (ch.charCodeAt(0) === 34 && !inSingle) { inDouble = !inDouble; current += ch; i++; continue; }
    if (!inSingle && !inDouble) {
      const prevCh = i === 0 ? ' ' : s[i - 1];
      if (ch === '#' && (i === 0 || /[\s;|&({]/.test(prevCh))) { inComment = true; current += ch; i++; continue; }
    }
    if (!inSingle && !inDouble && (ch === '(' || ch === ')') && !(ch === '(' && i > 0 && s[i - 1] === '$')) {
      if (ch === '(') depth++;
      else if (depth === 0) unbalanced = true; // 多余 ')'：不平衡括号（保守化判据）
      else depth--;
      if (current) parts.push({ text: current, paren: null });
      parts.push({ text: '', paren: ch });
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current) parts.push({ text: current, paren: null });
  return { parts, depth, unbalanced };
}

// ---- git push 实例级解析栈（SEE-1530 RC-A/C/D 精化）----

function stripTokenQuotes(t) {
  return (t || '').replace(/^['"]|['"]$/g, '');
}

// git 全局旗标扫描（RC-A 精化，取代旧「2 字符一律跳旗标+值」规则——该规则把
// 无值短旗标 -p/--paginate、-P/--no-pager 的后续词当值吞掉，`git -p push` 漏检）：
//   -C <dir> / -c name=val：真带值短旗标，跳旗标+值（SEE-1516 FN 修复语义保留）
//   -p / -P：无值；合并簇逐字符判定（`-pC dir` = -p + -C dir）
//   未知旗标按无值（不吞词即不漏检，偏 deny 方向）
//   长旗标逐个跳过（既有行为，`--git-dir <dir>` 分离值形态维持旧 FN 面不扩面）
function scanGitInvocation(tokens, start) {
  let j = start + 1;
  const cdirs = [];
  while (j < tokens.length && tokens[j].startsWith('-') && tokens[j] !== '--') {
    const t = tokens[j];
    if (t === '-C' || t === '-c') {
      if (t === '-C' && j + 1 < tokens.length) cdirs.push(stripTokenQuotes(tokens[j + 1]));
      j += 2;
      continue;
    }
    if (t.startsWith('--')) { j++; continue; }
    let valued = false;
    for (let k = 1; k < t.length; k++) {
      const ch = t[k];
      if (ch !== 'C' && ch !== 'c') continue;
      const attached = t.slice(k + 1);
      if (attached) {
        if (ch === 'C') cdirs.push(stripTokenQuotes(attached));
        j++;
      } else if (j + 1 < tokens.length) {
        if (ch === 'C') cdirs.push(stripTokenQuotes(tokens[j + 1]));
        j += 2;
      } else {
        j++;
      }
      valued = true;
      break;
    }
    if (!valued) j++;
  }
  return { isPush: tokens[j] === 'push', cdirs, tailStart: j + 1 };
}

// 段内全部 push 实例解析（RC-D：旧逻辑每段只解析第一个 push，注释内/后续 push
// 盲区）。注释（#…）不剥离——注释隐藏的第二 push 参与判定（遮蔽形态 deny 主
// 语义，SEE-1530 定案）；引号串为单 token，内嵌命令文本天然不参与。实例尾片
// 以下一实例的 git 词为界，避免相邻实例参数互渗。
// SEE-1829 §SPEC-024：注释起点（裸 `#` token）截断普通 push 的尾片——注释里的
// 撇号/引号/裸 main 词不再并进前一个 push 的参数；位于注释内（自身 gitIdx ≥ 注释
// 起点）的 push 实例不受此界，照常独立判定。
// 目标25：段内命令词下标——跳过赋值、保留字、包装词及其旗标/值（复用旗标表），
// 返回第一个真正的命令词下标；无命令词返回 -1。用于判定剥引号后的 `git` 是否在
// 命令位置（`git "push" origin master` 判真，而 `echo git "push" origin master`
// 里 git 只是 echo 的参数、保持判假）。
function gitCommandPos(tokens, uq) {
  let wrapper = null;
  let optionsEnded = false;
  let positionalLeft = 0;
  const splitBudget = { left: 32 };
  let k = 0;
  while (k < tokens.length) {
    const raw = tokens[k];
    if (optionsEnded) return k;                                                  // -- 之后首词即命令词
    if (raw === '--' && wrapper !== null) { optionsEnded = true; k++; continue; }
    if (!optionsEnded && /^['"]?[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) { k++; continue; }
    if (wrapper !== null && !optionsEnded && raw.length > 1 && raw[0] === '-') {
      const spec = WRAPPER_FLAG_TABLE[wrapper];
      if (raw[1] === '-') {
        const eq = raw.indexOf('=');
        const name = eq > 0 ? raw.slice(0, eq) : raw;
        const valued = spec ? spec.valueLong.has(name) : false;
        k += (valued && eq === -1) ? 2 : 1;
        continue;
      }
      let advance = 1;
      if (spec) {
        for (let q = 1; q < raw.length; q++) {
          if (spec.valueShort.has(raw[q])) { advance = raw.slice(q + 1) ? 1 : 2; break; }
        }
      }
      k += advance;
      continue;
    }
    if (wrapper !== null && !optionsEnded && raw === '-' && (wrapper === 'env' || wrapper === 'su' || wrapper === 'runuser')) { k++; continue; }
    const w = uq[k];
    if (HEREDOC_RESERVED.has(w)) { k++; continue; }
    const base = w.split('/').pop();
    if (HEREDOC_WRAPPERS.has(base)) {
      wrapper = base;
      optionsEnded = false;
      const spec = WRAPPER_FLAG_TABLE[wrapper];
      positionalLeft = spec && spec.positional ? 1 : 0;
      k++;
      continue;
    }
    if (wrapper !== null && positionalLeft > 0 && !raw.startsWith('-')) { positionalLeft--; k++; continue; }
    return k;
  }
  return -1;
}

function scanGitPushInstances(seg) {
  const tokens = tokenize(seg);
  const uq = tokens.map(unquoteArgText);                                         // 1:1 逐 token 剥引号（不拆词）
  const commentIdx = tokens.findIndex(t => t.startsWith('#'));
  const cmdPos = gitCommandPos(tokens, uq);
  // 两个扫描面：既有裸词扫描（raw `git` 任意位置，保持既有判定面）+ 命令位置的
  // 剥引号扫描（目标25：`"git"`、`pus""h`、带引号旗标与 refspec）。命令位置上的
  // 实例统一用剥引号词解析（旗标/refspec 比对按还原后的词），非命令位置的裸词
  // 实例沿用 raw 词（`echo git "push" …` 等纯文本形态不因剥引号新增判真）。
  const hitsMap = new Map();
  for (let idx = 0; idx < tokens.length; idx++) {
    if (tokens[idx] === 'git') {
      const inv = scanGitInvocation(idx === cmdPos ? uq : tokens, idx);
      if (inv.isPush) hitsMap.set(idx, idx === cmdPos);
    }
  }
  if (cmdPos >= 0 && uq[cmdPos] === 'git' && !hitsMap.has(cmdPos)) {
    const inv = scanGitInvocation(uq, cmdPos);
    if (inv.isPush) hitsMap.set(cmdPos, true);
  }
  const hits = [...hitsMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([idx, useUq]) => {
      const inv = scanGitInvocation(useUq ? uq : tokens, idx);
      return { gitIdx: idx, cdirs: inv.cdirs, tailStart: inv.tailStart, useUq };
    });
  const instances = hits.map((h, i) => {
    const arr = h.useUq ? uq : tokens;
    const nextGit = i + 1 < hits.length ? hits[i + 1].gitIdx : tokens.length;
    const end = (commentIdx >= 0 && h.gitIdx < commentIdx) ? Math.min(nextGit, commentIdx) : nextGit;
    return {
      cdirs: h.cdirs,
      tail: arr.slice(h.tailStart, Math.max(h.tailStart, end)),
    };
  });
  return { tokens, instances };
}

// push_refspec exclude 的实例级语义（RC-C）：旧实现按正则滤除整段，混合 refspec
// 段（真实 master push + --delete tmpb）整段逃逸。新语义 = 逐 token 判定：命中
// exclude 的 token 按删除旗标消费并吞掉其后 ref 参数（--delete <ref> / -d <ref>
// 成对，参数为旗标形态时不吞），剩余 token 即有效 refspec 面。
function consumeExcludedTokens(tokens, re) {
  if (!(re instanceof RegExp)) return { tokens, hadExcluded: false };
  const out = [];
  let hadExcluded = false;
  for (let i = 0; i < tokens.length; i++) {
    if (re.test(tokens[i])) {
      hadExcluded = true;
      if (i + 1 < tokens.length && !tokens[i + 1].startsWith('-')) i++;
      continue;
    }
    out.push(tokens[i]);
  }
  return { tokens: out, hadExcluded };
}

// 实例判定共用：纯删除 push = exclude 命中且无有效 refspec（positional < 2，
// 即只剩 remote）——Owner 定案删除不走本门（含 `--delete x -f` 误带 force 形态，
// 与旧整段滤除同判定）；push_refspec 与 repo target:push 两侧同口径跳过。
function evaluatePushInstance(inst, excludeRe) {
  const consumed = consumeExcludedTokens(inst.tail, excludeRe);
  const positionals = consumed.tokens.filter(t => t !== '--' && !t.startsWith('-'));
  return {
    consumed,
    positionals,
    isPureDelete: consumed.hadExcluded && positionals.length < 2,
  };
}

// 双 -C 相对链按 git 真实语义锚定（OB-5）：后续非绝对 -C 相对前一个 -C 的目录
// （git(1) -C 条目原文）。旧实现只取最后一个 -C 并锚回会话 cwd，相对链落空误拦。
function resolveCdirChain(base, cdirs) {
  let acc = base;
  for (const c of cdirs) acc = path.isAbsolute(c) ? c : path.resolve(acc, c);
  return acc;
}

// ---- evaluator factory ----

function safeRegex(pattern) {
  try { return new RegExp(pattern); } catch (e) { return null; }
}

// git URL 归一化：抹平 https/ssh/scp/git 协议、大小写、尾部斜杠、.git 后缀，
// 使注册表 git 字段与本机 remote get-url origin 的任意合法形态可等值比对。
function normalizeGitUrl(url) {
  let u = String(url || '').trim().toLowerCase();
  u = u.replace(/\/+$/, '');
  u = u.replace(/\.git$/, '');
  u = u.replace(/^(https?|ssh|git):\/\//, '');
  u = u.replace(/^git@([^:/]+)[:/]/, '$1/');
  return u;
}

function createEvaluator(payload, opts) {
  const env = opts || {};
  const cwd = env.cwd || process.env.PWD || '';
  const projectId = env.taskId || process.env.MULTICA_TASK_ID || '';
  const projectRoot = env.projectRoot || '';

  const toolName = String(payload.tool_name || '');
  const toolInput = payload.tool_input || {};
  const cmd = typeof toolInput.command === 'string' ? toolInput.command : '';
  const filePath = toolInput.file_path || toolInput.filePath || '';
  const toolInputContent = typeof toolInput.content === 'string' ? toolInput.content : '';
  const hookEvent = String(payload.hook_event_name || '');

  // ---- lazy data sources (plan §7) ----
  let transcriptLoaded = false;
  let transcriptAvailable = false;
  let usedSkills = new Set();
  let runBashCommands = [];

  function loadTranscript() {
    if (transcriptLoaded) return;
    transcriptLoaded = true;
    if (!projectId || !TASK_ID_RE.test(projectId)) { transcriptAvailable = false; return; }
    try {
      const raw = execSync('multica issue run-messages ' + projectId + ' --output json',
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000 });
      const messages = JSON.parse(raw);
      transcriptAvailable = true;
      for (const msg of messages) {
        if (msg.type === 'tool_use' && msg.tool === 'Skill' && msg.input?.skill) usedSkills.add(msg.input.skill);
        if (msg.type === 'tool_use' && msg.tool === 'Bash' && msg.input?.command) runBashCommands.push(msg.input.command);
      }
    } catch (e) { transcriptAvailable = false; }
  }

  let branchLoaded = false;
  let gitBranch = '';
  function loadBranch() {
    if (branchLoaded) return gitBranch;
    branchLoaded = true;
    try {
      gitBranch = execSync('git rev-parse --abbrev-ref HEAD', {
        cwd: projectRoot || cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
    } catch (e) { gitBranch = ''; }
    return gitBranch;
  }

  // ---- repo + registry（懒加载，per-payload 缓存；Owner 定案 2026-11-03）----
  // 会话仓库解析：projectRoot || cwd → git toplevel（worktree/gitdir 场景回退
  // --git-dir 父目录）→ origin URL 归一化。注册表 = repos.json（id → git 集），
  // HOOK_REPO_REGISTRY 可覆写。任一环节不可用 → repoInfo=null / 注册表空集，
  // repo op 恒 false（保守方向：门禁作用域不命中、豁免不生效）+ 一次性 WARN。
  let repoLoaded = false;
  let repoInfo = null; // { root, url } | null
  let registryWarned = false;

  function warnOnce(msg) {
    if (registryWarned) return;
    registryWarned = true;
    if (typeof env.warn === 'function') env.warn(msg);
  }

  // 单目录仓库探测（toplevel → origin URL 归一化），per-payload 缓存供会话仓与
  // push 目标仓解析共用。非 git 目录 → null。
  const repoAtCache = new Map(); // absDir -> { root, url } | null
  function resolveRepoAt(dir) {
    if (repoAtCache.has(dir)) return repoAtCache.get(dir);
    let root = '';
    try {
      root = execSync('git rev-parse --show-toplevel', {
        cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000,
      }).trim();
    } catch (e) {
      try {
        const gitdir = execSync('git rev-parse --git-dir', {
          cwd: dir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000,
        }).trim();
        if (gitdir) { root = path.isAbsolute(gitdir) ? path.dirname(gitdir) : path.resolve(dir, path.dirname(gitdir)); }
      } catch (e2) { /* 非 git 目录 → root 空 */ }
    }
    if (!root) { repoAtCache.set(dir, null); return null; }
    let url = '';
    try {
      // execFileSync 直排 argv（不经 shell）：root 来自 git 输出，含引号/元字符也安全
      url = execFileSync('git', ['-C', root, 'remote', 'get-url', 'origin'], {
        encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 5000,
      }).trim();
    } catch (e) { /* 无 origin → url 空 */ }
    const info = { root, url: normalizeGitUrl(url) };
    repoAtCache.set(dir, info);
    return info;
  }

  function loadRepo() {
    if (repoLoaded) return repoInfo;
    repoLoaded = true;
    const probeDirs = [...new Set([projectRoot || cwd, cwd].filter(Boolean))];
    for (const dir of probeDirs) {
      const info = resolveRepoAt(dir);
      if (info) return repoInfo = info;
    }
    return repoInfo = null;
  }

  let registryLoaded = false;
  let registryMap = null; // Map<id, Set<normalized url>>
  function loadRegistry() {
    if (registryLoaded) return registryMap;
    registryLoaded = true;
    const regPath = env.registryPath || '';
    if (!regPath) return registryMap = new Map();
    let raw;
    try { raw = fs.readFileSync(regPath, 'utf8'); } catch (e) {
      warnOnce('repo-registry-unavailable path=' + regPath + ' err=' + e.message + ' -> repo op 恒 false');
      return registryMap = new Map();
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) {
      warnOnce('repo-registry-parse path=' + regPath + ' err=' + e.message + ' -> repo op 恒 false');
      return registryMap = new Map();
    }
    const map = new Map();
    for (const r of (Array.isArray(parsed && parsed.repos) ? parsed.repos : [])) {
      if (!r || typeof r.id !== 'string' || r.id === '') continue;
      const urls = (Array.isArray(r.git) ? r.git : [r.git]).filter(g => typeof g === 'string' && g !== '');
      map.set(r.id, new Set(urls.map(normalizeGitUrl)));
    }
    return registryMap = map;
  }

  // ---- push 有效目标仓解析（SEE-1527：belt 豁免锚点去字面量化）----
  // 旧 belt = 命令串含 "/dev-forge" 子串，路径敏感：dev-forge 检出目录名不含
  // 字面量时，KOL/gqt 会话对它的合法 push 被真实误拦（跨仓误拦，生产可达）。
  // 新锚点 = 逐 push 实例解析有效目标仓（实例内 -C 链优先（OB-5 git 语义锚定），
  // 其次前置 cd 链，否则会话 cwd；附着短旗标 -C<path> 与引号路径一并支持）→
  // toplevel → origin URL 归一化 → 注册表判定，路径形态无关。
  // 保守方向（豁免不生效 = 门禁照常）：无 push 段、任一目标不可解析（变量插值
  // cd / cd 无参 / 非 git / 无 origin / 注册表不可用）→ 恒 false；多 push 段取
  // all 口径 —— any 口径会让复合命令里注册仓的 push 借道逃逸，属门禁弱化。
  function parseCdDir(seg) {
    const tokens = tokenize(seg);
    let i = 0;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=\S+$/.test(tokens[i])) i++;
    if (tokens[i] !== 'cd') return undefined; // undefined = 非 cd 段
    i++;
    // OB-3（SEE-1530）：cd 旗标（-P/-L，POSIX cd 旗标无值）跳过后取目录——旧实现
    // 遇 `-` 开头参数即判不可解析（保守误拦 `cd -P <path> && git push`）；
    // `--` 为旗标终止符，其后首 token 直接视为目录。
    let afterDashDash = false;
    while (i < tokens.length) {
      if (!afterDashDash && tokens[i] === '--') { afterDashDash = true; i++; continue; }
      if (!afterDashDash && tokens[i].startsWith('-')) { i++; continue; }
      break;
    }
    const raw = tokens[i];
    if (!raw) return null; // null = 不可解析（cd 无参 / 纯旗标）
    // 循环不变量：此处 afterDashDash 必为 true，或 raw 不以 '-' 开头（二者皆因
    // 旗标跳值 while 只在两条件下 break）——非 cd 段/纯旗标形态已先行返回。
    if (/[$`]/.test(raw)) return null; // 变量插值不可解析（毒化链语义保留）
    const tok = stripTokenQuotes(raw); // OB-2 同源：引号剥离（与 -C 捕获一致）
    return tok || null;
  }

  const pushTargetsCache = new Map(); // exclude 正则串 → 目标仓 info 数组
  function loadPushTargetInfos(exclude) {
    if (!cmd) return [];
    const key = typeof exclude === 'string' ? exclude : '';
    if (pushTargetsCache.has(key)) return pushTargetsCache.get(key);
    const excludeRe = key ? safeRegex(key) : null;
    const segments = extractCommandsWithSeps(cmd);
    const mainChain = { tracked: null, unresolvable: false }; // 主 shell 链（深度 0）
    const groupStack = [];                                    // '(' 组帧栈：{saved 入口态, work 组局部工作链}
    const dirs = [];
    let prevSep = '';
    let savedChain = null;      // 边界快照：左侧段执行前的活跃链引用及其状态
    let savedTracked = null;
    let savedUnresolvable = false;

    const activeChain = () => (groupStack.length ? groupStack[groupStack.length - 1].work : mainChain);

    const processPiece = (text, chain) => {
      const cd = parseCdDir(text);
      if (cd !== undefined) {
        if (cd === null) { chain.unresolvable = true; chain.tracked = null; return; }
        chain.tracked = path.isAbsolute(cd) ? cd : path.resolve(chain.tracked || cwd, cd);
        chain.unresolvable = false;
        return;
      }
      for (const inst of scanGitPushInstances(text).instances) {
        const ev = evaluatePushInstance(inst, excludeRe);
        if (ev.isPureDelete) continue; // 纯删除 push 不入 belt 目标（Owner 定案）
        // OB-1（附着 `-C<path>` 由 scanGitInvocation 捕获）；OB-5 链按 git 语义
        // 锚定；OB-4 别名远端不在本函数语义面（origin-URL 身份判定冻结不改）。
        dirs.push(chain.unresolvable ? null : resolveCdirChain(chain.tracked || cwd, inst.cdirs));
      }
    };

    const nestStack = []; // 嵌套提取组（子进程）入口快照栈（可重入）：in 入栈，out 出栈恢复
    let parenError = false; // 不平衡括号（多余 ')' / 残留未闭合帧）→ 整体保守 deny
    let parenDepth = 0; // 跨段累积括号深度
    for (const seg of segments) {
      if (seg.nest === 'in') {
        // R-C（SEE-1530 复验 2）：bash -c/sh -c 子进程边界——嵌套组独占作用域：
        // 入栈保存主链与外层组帧，组内从未闭合 `(` 泄漏的组帧不出组（nest-out
        // 整组丢弃 = 不平衡括号保守化）；栈结构支持解释器正文递归产生的多层组。
        nestStack.push({
          tracked: mainChain.tracked,
          unresolvable: mainChain.unresolvable,
          stack: groupStack.slice(),
        });
        groupStack.length = 0;
        prevSep = '';
        continue;
      }
      if (seg.nest === 'out') {
        // 子进程退出：嵌套组内 cd 不外溢（链与泄漏组帧整组丢弃），恢复外层。
        const saved = nestStack.pop();
        if (saved) {
          mainChain.tracked = saved.tracked;
          mainChain.unresolvable = saved.unresolvable;
          groupStack.length = 0;
          for (const f of saved.stack) groupStack.push(f);
        }
        prevSep = '';
        continue;
      }
      const cur = activeChain();
      // R-B/V12（SEE-1530 复验 + hardener 增量 2）：子 shell 边界（&/|/|&）左侧
      // 段自身的 cd 不外溢——恢复「左侧段执行前」状态。快照按链身份恢复：
      //  ① 链未变（边界两侧同上下文）→ 恢复快照值（R-B：既有同 shell 锚保留；
      //     D-1：左段自身 cd 被撤销）；
      //  ② 链已变（左段内组开/合事件跨边界）→ 组局部链恢复组入口态（栈顶），
      //     主链保持现值——组内锚从不入主链，不得经边界复位复活（V12 修复：
      //     `(cd DF && push) & push` 右段 push 须落会话 cwd）。
      if (prevSep === '&' || prevSep === '|' || prevSep === '|&') {
        if (cur === savedChain) {
          cur.tracked = savedTracked;
          cur.unresolvable = savedUnresolvable;
        } else if (groupStack.length) {
          // 跨组边界：cur = 组局部工作链，恢复到组入口态快照（saved 与 work 分离
          // ——V12 二次定位：若以 work 自身作 entry，恢复即自赋值 no-op，组内锚
          // 复活）。cur 为主链时（栈空）不恢复——组事件属主 shell 簿记，主链现值
          // 即边界时刻的组外链。
          const entry = groupStack[groupStack.length - 1].saved;
          cur.tracked = entry.tracked;
          cur.unresolvable = entry.unresolvable;
        }
      }
      savedChain = cur;
      savedTracked = cur.tracked;
      savedUnresolvable = cur.unresolvable;
      prevSep = seg.sep;
      // R-A/O-5（SEE-1530 复验）：'(' 子 shell 组内的 cd 只影响组内——压栈保存
      // 组入口态快照（saved）并新建组局部工作链（work，继承入口 cwd），')' 弹栈
      // 丢弃 work；组内 push 保持真锚定（`(cd DF && git push)` allow）。花括号组
      // 是同 shell，不建栈。
      const pr = splitParenPieces(seg.text, parenDepth);
      if (pr.unbalanced) parenError = true; // 多余 ')'（累积深度下的不平衡）→ 保守化（§SPEC-010）
      parenDepth = pr.depth;
      for (const piece of pr.parts) {
        if (piece.paren === '(') {
          const cur0 = activeChain();
          groupStack.push({
            saved: { tracked: cur0.tracked, unresolvable: cur0.unresolvable },
            work: { tracked: cur0.tracked, unresolvable: cur0.unresolvable },
          });
          continue;
        }
        if (piece.paren === ')') {
          if (!groupStack.length) parenError = true; // 多余 ')' → 保守化（§SPEC-010）
          else groupStack.pop();
          continue;
        }
        processPiece(piece.text, activeChain());
      }
    }
    if (parenError || groupStack.length > 0) dirs.length = 0; // 不平衡括号 → belt 不可解析（deny 方向）
    const uniq = [];
    const seen = new Set();
    for (const d of dirs) {
      const k = d === null ? '\u0000unresolvable' : d;
      if (!seen.has(k)) { seen.add(k); uniq.push(d); }
    }
    const infos = uniq.map(d => (d === null ? null : resolveRepoAt(d)));
    pushTargetsCache.set(key, infos);
    return infos;
  }

  function repoMatches(registry, node, repo) {
    if (node.registered === true) {
      for (const urls of registry.values()) if (urls.has(repo.url)) return true;
      return false;
    }
    for (const id of (Array.isArray(node.in) ? node.in : [])) {
      const urls = registry.get(String(id));
      if (urls && urls.has(repo.url)) return true;
    }
    return false;
  }

  function matchRepo(node) {
    const registry = loadRegistry();
    if (node.target === 'push') {
      const infos = loadPushTargetInfos(node.exclude);
      if (!infos.length || infos.some(i => !i)) return false;
      return infos.every(info => repoMatches(registry, node, info));
    }
    const repo = loadRepo();
    if (!repo || !repo.url) return false; // 非 git / 无 origin → 恒 false
    return repoMatches(registry, node, repo);
  }

  let contentLoaded = false;
  let commentContent = null; // null = unavailable
  function loadCommentContent() {
    if (contentLoaded) return commentContent;
    contentLoaded = true;
    if (!cmd) { commentContent = toolInputContent || null; return commentContent; }
    for (const seg of extractCommands(cmd)) {
      const parsed = parseCommand(seg);
      if (!parsed) continue;
      const cf = parsed.flags['--content-file'];
      if (typeof cf === 'string') {
        // SEE-1333 D1：多候选回退平移自 mention-check.sh（SEE-1053/1054 语义）——
        // hook 进程 cwd ≠ workdir 时相对路径仍可解析；cwd/.. 兜底 workdir 根与 repo 子目录错位
        const bases = [cwd, projectRoot, process.env.MULTICA_WORKDIR, cwd ? path.dirname(cwd) : ''];
        for (const base of bases) {
          if (!base) continue;
          try {
            const abs = path.isAbsolute(cf) ? cf : path.join(base, cf);
            if (fs.existsSync(abs)) { commentContent = fs.readFileSync(abs, 'utf8'); return commentContent; }
          } catch (e) { /* try next base */ }
        }
        commentContent = ''; // file flagged but unreadable → empty body (v1 semantics)
        return commentContent;
      }
      if (typeof parsed.flags['--content'] === 'string') { commentContent = parsed.flags['--content']; return commentContent; }
      if (parsed.flags['--content-stdin'] === true || typeof parsed.flags['--content-stdin'] === 'string') {
        commentContent = '';
        return commentContent;
      }
    }
    commentContent = toolInputContent || null;
    return commentContent;
  }

  // ---- per-op matchers ----

  function matchCommandConstraints(node, cmdStr) {
    const parsed = parseCommand(cmdStr);
    if (!parsed) return false;
    if (typeof node.command === 'string' && node.command !== '') {
      // v1 bash_executed 兼容字段：base 名精确过滤（仅 run 语境使用）
      if (parsed.base !== node.command) return false;
    }
    if (typeof node.pattern === 'string' && node.pattern !== '') {
      // v1 command_pattern 语义：锚定 base+subcommand 前缀
      const fullCmd = parsed.base + (parsed.subcommand ? ' ' + parsed.subcommand : '');
      const re = safeRegex('^' + node.pattern);
      if (!re || !re.test(fullCmd)) return false;
    }
    if (typeof node.has_flag === 'string' && node.has_flag !== '') {
      if (!(node.has_flag in parsed.flags)) return false;
      if (node.flag_has_value === true) {
        const val = parsed.flags[node.has_flag];
        if (val === true || (typeof val === 'string' && val.replace(/^['"]|['"]$/g, '').trim().length === 0)) return false;
      }
    }
    return true;
  }

  function matchKeyword(node, cmdStr) {
    if (typeof node.keyword === 'string' && node.keyword !== '') return cmdStr.includes(node.keyword);
    return true;
  }

  function evalCommandCurrent(node) {
    if (!cmd) return false;
    let segments = extractCommands(cmd);
    if (typeof node.exclude === 'string' && node.exclude !== '') {
      const re = safeRegex(node.exclude);
      if (re) segments = segments.filter(s => !re.test(s));
    }
    for (const seg of segments) {
      if (matchCommandConstraints(node, seg) && matchKeyword(node, seg)) return true;
    }
    return false;
  }

  // ---- push-refspec 结构化解析（SEE-1516 §SPEC-022 / fingerprint 7501c09c15a4；
  //      SEE-1530 实例级化 + exclude 语义精化）----
  // gates keyword 子串（` master`/` main`/`:refs/heads/master`）与 force 短簇枚举
  // 的 FP/FN 根治：token 级解析 git push refspecs，取代裸子串/枚举。
  //   master 形态 token 级精确匹配（`main-branch`/`maintenance` 分支名不再误拦 FP）
  //   refspec 形态全覆盖（`HEAD:master`/`+HEAD:refs/heads/master` 不再漏检 FN）
  //   force 短簇全簇判定（含 -nf/-vf/句尾 -f，--no-force 显式豁免）
  //   SEE-1530：每段全部 push 实例逐一判定（旧只看首 push）；exclude 由整段滤除
  //   改为实例内删除旗标成对消费（混合 refspec 不再整段逃逸）
  function evalPushRefspec(node) {
    if (!cmd) return false;
    const kind = node.kind === 'force' ? 'force' : 'master';
    const excludeRe = typeof node.exclude === 'string' && node.exclude !== ''
      ? safeRegex(node.exclude) : null;
    const segments = extractCommands(cmd);
    for (const seg of segments) {
      for (const inst of scanGitPushInstances(seg).instances) {
        const ev = evaluatePushInstance(inst, excludeRe);
        if (ev.isPureDelete) continue; // 纯删除 push 不走本门（Owner 定案）
        const after = ev.consumed.tokens;
        if (kind === 'force') {
          let noForce = false;
          let force = false;
          for (const t of after) {
            if (t === '--') continue;
            if (t.startsWith('--')) {
              if (t === '--no-force' || t.startsWith('--no-force=')) { noForce = true; continue; }
              if (t === '--force' || t.startsWith('--force=') ||
                  t === '--force-with-lease' || t.startsWith('--force-with-lease=')) {
                force = true;
              }
              continue;
            }
            if (t.startsWith('-')) {
              // 短簇全簇判定：任何含 f 的短簇（-f/-nf/-vf/-fo/-uf）皆 force
              if (t.indexOf('f') !== -1) force = true;
              continue;
            }
            if (t.startsWith('+')) force = true; // +refspec 加号 force 形态
          }
          // 目标27 撤回收窄：强推旗标（或 +refspec）在场即判强推真，与位置参数个数
          // 无关（`git push -f`、`git push -f origin` 是对当前分支/默认远端的强推，
          // `git push -f --all origin` 强推所有分支——强推一律拦）；纯删除仍按既有
          // exclude 规则豁免。
          if (force && !noForce) return true;
          continue;
        }
        // kind === 'master'：refspec remote 侧 token 级精确匹配
        // 首 positional 为 remote 名（≥2 positionals 时），其余为 refspecs
        const refs = ev.positionals.length >= 2 ? ev.positionals.slice(1) : ev.positionals;
        for (const raw of refs) {
          const remote = raw.replace(/^\+/, '')
            .split(':').pop()
            .replace(/^refs\/heads\//, '')
            .replace(/^["']|["']$/g, '');
          if (remote === 'master' || remote === 'main') return true;
        }
      }
    }
    return false;
  }

  function evalCommandRun(node) {
    loadTranscript();
    if (!transcriptAvailable) return false;
    let cmds = runBashCommands;
    if (typeof node.exclude === 'string' && node.exclude !== '') {
      const re = safeRegex(node.exclude);
      if (re) cmds = cmds.filter(c => !re.test(c));
    }
    if (typeof node.command === 'string' && node.command !== '') {
      cmds = cmds.filter(c => {
        const t = c.trim();
        const s = t.indexOf(' ');
        return (s === -1 ? t : t.substring(0, s)) === node.command;
      });
    }
    if (typeof node.keyword === 'string' && node.keyword !== '') {
      const withBase = cmds.filter(c => matchCommandConstraints(node, c));
      const argsList = withBase.map(c => {
        const t = c.trim();
        const s = t.indexOf(' ');
        return s === -1 ? '' : t.substring(s + 1);
      });
      return argsList.some(a => a.includes(node.keyword));
    }
    if (typeof node.pattern === 'string' && node.pattern !== '') {
      return cmds.some(c => matchCommandConstraints(node, c));
    }
    return cmds.length > 0;
  }

  function evalFile(node) {
    if (!filePath) return false;
    const patterns = Array.isArray(node.patterns) ? node.patterns : [];
    for (const pattern of patterns) {
      if (node.mode === 'regex') {
        const re = safeRegex(pattern);
        if (re && re.test(filePath)) return true;
        continue;
      }
      if (pattern.includes('*')) {
        const re = safeRegex('^' + pattern.replace(/\*/g, '.*') + '$');
        if (re && (re.test(filePath) || re.test(filePath.split('/').pop()))) return true;
      } else if (filePath === pattern || filePath.endsWith('/' + pattern) || filePath.split('/').pop() === pattern) {
        return true;
      }
    }
    return false;
  }

  function evalNode(node) {
    if (!node || typeof node !== 'object') return false;
    switch (node.op) {
      case 'payload': {
        // P2/S10：Stop 时点载荷判读（如 stop_hook_active 防循环）。零 I/O：
        // path 按 . 分段读 payload；字段缺失按 undefined 处理 —— 当 equals:false
        // 时 undefined 与 false 均视为「未置位」（Stop 首发载荷无 stop_hook_active
        // 字段，必须命中；引擎复驱载荷显式 true 时不命中）。
        if (typeof node.path !== 'string' || node.path === '') return false;
        let cur = payload;
        for (const seg of node.path.split('.')) {
          if (cur === null || cur === undefined || typeof cur !== 'object') { cur = undefined; break; }
          cur = cur[seg];
        }
        const isSet = cur !== undefined && cur !== null && cur !== false;
        if (node.equals === true) return isSet && cur === true;
        if (node.equals === false) return !isSet;
        // 字符串等值（plan-mode-allow 迁移引入）：字段存在且精确相等才命中；
        // 缺失/类型不符 → false。此前字符串 equals 退化为 isSet，仅因 on.in 收窄
        // 而未暴露（repo-checkout-mount），对 permission_mode 这类多值字段是致命歧义。
        if (typeof node.equals === 'string') return cur === node.equals;
        return isSet;
      }
      case 'event': {
        if (Array.isArray(node.in)) return node.in.includes(hookEvent);
        if (Array.isArray(node.except)) return !node.except.includes(hookEvent);
        return true;
      }
      case 'tool': {
        if (Array.isArray(node.in)) return node.in.includes(toolName);
        if (typeof node.pattern === 'string') {
          const re = safeRegex(node.pattern);
          return !!(re && re.test(toolName));
        }
        return false;
      }
      case 'command':
        return node.scope === 'run' ? evalCommandRun(node) : evalCommandCurrent(node);
      case 'push_refspec':
        // SEE-1516 §SPEC-022：git push refspec 结构化判定（token 级，替代 keyword 子串）
        return evalPushRefspec(node);
      case 'file':
        return evalFile(node);
      case 'content': {
        const body = loadCommentContent();
        if (body === null || typeof node.pattern !== 'string' || node.pattern === '') return false;
        const re = safeRegex(node.pattern);
        return !!(re && re.test(body));
      }
      case 'used_skill':
        loadTranscript();
        return usedSkills.has(node.skill);
      case 'cwd': {
        // 零 I/O 会话 cwd 正则（harness-console-plan §「声明 vs 强制」预留的仓库级
        // 条件扩展点）。与 branch 的非 git 恒 false 不同：cwd 缺失时恒 false，
        // 规则作者用 not(cwd...) 做仓库豁免时该保守方向 = 豁免不生效、门禁照常。
        if (typeof node.pattern !== 'string' || node.pattern === '') return false;
        const re = safeRegex(node.pattern);
        return !!(re && re.test(cwd));
      }
      case 'repo':
        // devforge 注册表驱动的仓库门控（Owner 定案 2026-11-03）：凭 origin git
        // URL 判定会话仓库是否属于注册仓库。非 git/无 origin/注册表不可用 → 恒 false。
        return matchRepo(node);
      case 'branch': {
        const b = loadBranch();
        if (!b) return false; // 非 git 目录恒 false（M1 注记）
        return Array.isArray(node.in) && node.in.includes(b);
      }
      case 'all':
        return Array.isArray(node.args) && node.args.every(evalNode);
      case 'any':
        return Array.isArray(node.args) && node.args.some(evalNode);
      case 'not':
        return !evalNode(node.arg);
      default:
        return false;
    }
  }

  return {
    evaluate: evalNode,
    // 暴露给引擎诊断/测试
    sources: {
      get transcriptAvailable() { loadTranscript(); return transcriptAvailable; },
      branch: loadBranch,
      commentContent: loadCommentContent,
      repo: loadRepo,
      registry: loadRegistry,
    },
  };
}

module.exports = {
  createEvaluator,
  parseCommand,
  splitShellCommands,
  extractCommands,
  normalizeGitUrl,
};
