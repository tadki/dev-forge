#!/bin/bash
# forge CLI 版本树集成测试：forge get ref@<hash> 支持树 hash（truth/projection 分支可读）
# 自包含：临时 DEVFORGE_ROOT/ASSETS/PROJECTIONS/HOME，结束清理。
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FORGE="$REPO_ROOT/bin/forge"
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT

export DEVFORGE_ROOT="$SCRATCH/devforge"
export FORGE_ASSETS_ROOT="$DEVFORGE_ROOT/assets"
export FORGE_PROJECTIONS_ROOT="$SCRATCH/proj"
export HOME="$SCRATCH/home"
mkdir -p "$DEVFORGE_ROOT/assets" "$FORGE_PROJECTIONS_ROOT" "$HOME" "$HOME/.local/share/dev-forge/versioning"
cat > "$DEVFORGE_ROOT/forge-registry.json" <<'EOF'
{"entries":{"script:t":{"kind":"script","name":"t","truth_files":["t.sh"],"proj_rel":"scripts/t"}}}
EOF
echo "truth v1" > "$DEVFORGE_ROOT/assets/t.sh"

fail=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1 (got [$2] want [$3])"; fail=1; fi; }

# 1) 旧投影线仍工作（sync）
"$FORGE" sync script:t >/dev/null 2>&1
check "sync materializes" "$(cat "$FORGE_PROJECTIONS_ROOT/scripts/t/t.sh")" "truth v1"

# 2) 版本树（@forge/versioning 布局）：truth 分支存在，get ref@<hash> 从树读
TREE="$HOME/.local/share/dev-forge/versioning/script_t.git"
git init -q --bare "$TREE"
WT=$(mktemp -d)
printf 'tree v1\n' > "$WT/t.sh"
git init -q "$WT" >/dev/null 2>&1
( cd "$WT" && git add -A && git -c user.name=t -c user.email=t@l commit -qm "sync: tree v1" )
H=$(git -C "$WT" rev-parse HEAD)
# push into the versioning tree
git -C "$WT" push -q "$TREE" "HEAD:refs/heads/truth" 2>/dev/null || { echo "WARN: push failed (test setup)"; }
rm -rf "$WT"

# 3) forge get ref@<hash>：当 hash 在版本树中 → 从树读
OUT=$("$FORGE" get "script:t@$H" 2>&1)
CONTENT=$(echo "$OUT" | jq -r '.content // empty' 2>/dev/null)
check "get @hash reads tree truth" "$CONTENT" "tree v1"

# 4) forge tree <ref>：输出 truth + 提交
TOUT=$("$FORGE" tree script:t 2>&1)
echo "$TOUT" | grep -q "truth: $H" && echo "PASS: tree shows truth tip" || { echo "FAIL: tree output"; echo "$TOUT"; fail=1; }
echo "$TOUT" | grep -q "sync: tree v1" && echo "PASS: tree lists commits" || { echo "FAIL: tree commits"; fail=1; }

exit $fail
