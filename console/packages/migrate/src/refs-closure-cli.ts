// registry refs 闭包门禁 CLI：--registry <forge-registry.json> --assets-root <dir>
// stdout 输出 JSON {ok, fails}；有 FAIL 或参数缺失退出码 1。
import { readFileSync } from 'node:fs';
import { checkRegistryRefs, type RegistryRefEntry } from '@forge/collectors';

interface CliArgs {
  registry: string;
  assetsRoot: string;
}

function parseArgs(argv: string[]): CliArgs | null {
  const values: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--registry' || arg === '--assets-root') {
      const value = argv[i + 1];
      if (value === undefined) return null;
      values[arg] = value;
      i++;
    }
  }
  const registry = values['--registry'];
  const assetsRoot = values['--assets-root'];
  if (!registry || !assetsRoot) return null;
  return { registry, assetsRoot };
}

function loadEntries(path: string): { entries?: Record<string, RegistryRefEntry>; error?: string } {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (e) {
    return { error: `FAIL registry: cannot read ${path}: ${String(e).slice(0, 200)}` };
  }
  try {
    const parsed = JSON.parse(raw) as { entries?: unknown };
    if (!parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
      return { error: `FAIL registry: missing entries object in ${path}` };
    }
    return { entries: parsed.entries as Record<string, RegistryRefEntry> };
  } catch (e) {
    return { error: `FAIL registry: invalid JSON in ${path}: ${String(e).slice(0, 200)}` };
  }
}

const args = parseArgs(process.argv.slice(2));
if (!args) {
  process.stderr.write('usage: refs-closure-cli --registry <forge-registry.json> --assets-root <dir>\n');
  process.exit(1);
}

const loaded = loadEntries(args.registry);
const fails = loaded.entries ? checkRegistryRefs(loaded.entries, args.assetsRoot) : [loaded.error ?? 'FAIL registry: unknown error'];
const report = { ok: fails.length === 0, fails };
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (!report.ok) process.exit(1);
