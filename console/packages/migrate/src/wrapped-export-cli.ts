// 导出脚本 CLI：--store-dir <dir> --assets-root <dir> --registry <file> [--dry-run]
// stdout 输出 JSON 报告；缺参数退出码 1。
import { exportWrapped } from './wrapped-export.js';

interface CliArgs {
  storeDir: string;
  assetsRoot: string;
  registryPath: string;
  dryRun: boolean;
}

function parseArgs(argv: string[]): CliArgs | null {
  const values: Record<string, string> = {};
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--store-dir' || arg === '--assets-root' || arg === '--registry') {
      const value = argv[i + 1];
      if (value === undefined) return null;
      values[arg] = value;
      i++;
    }
  }
  const storeDir = values['--store-dir'];
  const assetsRoot = values['--assets-root'];
  const registryPath = values['--registry'];
  if (!storeDir || !assetsRoot || !registryPath) return null;
  return { storeDir, assetsRoot, registryPath, dryRun };
}

const args = parseArgs(process.argv.slice(2));
if (!args) {
  process.stderr.write(
    'usage: export-wrapped --store-dir <dir> --assets-root <dir> --registry <forge-registry.json> [--dry-run]\n'
  );
  process.exit(1);
}

const report = await exportWrapped(args);
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
