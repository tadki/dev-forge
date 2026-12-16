#!/bin/bash
# bootstrap.sh - one-shot first-install (SEE-1429 Phase 2)
# 备份现 settings hooks 段 → 按 hooks-registration.json 渲染全部时点注册行
# （绝对路径指向本检出）→ 幂等（重跑 diff=0）。运行期零部署动作：
# 注册链直指本仓检出，本地改文件即生效（editable 单一真源）。
set -euo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SELF_DIR/.." && pwd)"
SETTINGS="${1:-$HOME/.claude/settings.json}"
if [ "${1:-}" = "--settings" ]; then SETTINGS="${2:?--settings needs a path}"; fi
MANIFEST="$SELF_DIR/hooks-registration.json"
# 拆库口子（Owner 2026-12-16）：机制在 packages/engine/，内容在资产库（engine-paths.json 指路）
WRAPPER_DIR="$REPO_ROOT/packages/engine"
WRAPPER="$WRAPPER_DIR/hook-wrapper.sh"
ASSET_ROOT="${FORGE_ASSET_ROOT:-$(cd "$REPO_ROOT/.." && pwd)/dev-forge-assets}"
ENGINE_PATHS="$WRAPPER_DIR/engine-paths.json"


# ---- 修订 B：toolchain env 注入（写 ~/.config/dev-forge/toolchain.env）----
# systemd 单元以 EnvironmentFile 读取本文件取得 TARGET_REPO_ROOT；dev-forge 仓内
# 不落任何真实检出路径。用法：bootstrap.sh --write-toolchain-env --target-repo-root /path/to/repo
if [ "${1:-}" = "--write-toolchain-env" ]; then
  shift
  TRR=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --target-repo-root) TRR="$2"; shift 2 ;;
      *) echo "bootstrap: unknown arg $1" >&2; exit 1 ;;
    esac
  done
  [ -n "$TRR" ] && [ -d "$TRR/.dev" ] || { echo "bootstrap: --target-repo-root must point to a repo with .dev/" >&2; exit 1; }
  mkdir -p "$HOME/.config/dev-forge"
  printf '# written by dev-forge bootstrap (SEE-1429 revision B)\nTARGET_REPO_ROOT=%s\n' "$TRR" > "$HOME/.config/dev-forge/toolchain.env"
  echo "bootstrap: toolchain env written - $HOME/.config/dev-forge/toolchain.env"
  exit 0
fi

[ -f "$SETTINGS" ] || { echo "bootstrap: settings not found: $SETTINGS" >&2; exit 1; }
[ -f "$WRAPPER" ] || { echo "bootstrap: wrapper missing: $WRAPPER" >&2; exit 1; }
[ -f "$MANIFEST" ] || { echo "bootstrap: manifest missing: $MANIFEST" >&2; exit 1; }
# 资产库内容就位检查：内容缺失 = 钩子零行为，安装必须 loud-fail 而不是静默装出空壳
[ -f "$ASSET_ROOT/hooks/rules-v2.json" ] || { echo "bootstrap: asset rules missing: $ASSET_ROOT/hooks/rules-v2.json（设置 FORGE_ASSET_ROOT 指向 dev-forge-assets 检出）" >&2; exit 1; }

# 写引擎根配置（machine-local，不入库）：规则/脚本/仓库注册表全部指向资产库 hooks/
mkdir -p "$WRAPPER_DIR"
printf '{\n  "rulesDir": "%s",\n  "scriptsDir": "%s",\n  "repoRegistry": "%s"\n}\n' \
  "$ASSET_ROOT/hooks" "$ASSET_ROOT/hooks" "$ASSET_ROOT/hooks/repos.json" > "$ENGINE_PATHS"
echo "bootstrap: engine paths written → $ENGINE_PATHS (asset root: $ASSET_ROOT)"

TS="$(date -u +%Y%m%dT%H%M%SZ)"
BAK="$SETTINGS.bak-bootstrap-$TS"
# 同秒重跑防覆盖：备份名秒级粒度，已有同名备份时追加序号（旧 installer 同类缺陷的回归钉见 tests/test_v2_installer_p0.sh §2c/3b/4c）
n=1
while [ -e "$BAK" ]; do
  BAK="$SETTINGS.bak-bootstrap-$TS-$((n++))"
done
cp "$SETTINGS" "$BAK"
echo "bootstrap: settings backed up → $BAK"

node "$SELF_DIR/registry-patch.js" merge --settings "$SETTINGS" \
  --manifest "$MANIFEST" --global-hooks "$WRAPPER_DIR"

echo "bootstrap: verifying registration…"
if node "$SELF_DIR/registry-patch.js" verify --settings "$SETTINGS" \
  --manifest "$MANIFEST" --global-hooks "$WRAPPER_DIR"; then
  echo "bootstrap: OK — $(jq '.hook_points | length' "$MANIFEST") hook points registered → $WRAPPER_DIR"
else
  echo "bootstrap: verify FAILED — rollback.sh can restore $BAK" >&2
  exit 1
fi
