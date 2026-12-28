#!/bin/bash
# forge-registry refs 闭包 / 包装 schema 闸口（ADR-0013）。
# 硬门禁（FAIL 会挂 CI）：真实仓 refs 闭包通过 + 四类负样本必须被抓到
# （内容引用未进 refs / 坏 ref 节点 schema 违规 / dangling target / kind 不匹配）。
# 实现主体：console/packages/collectors checkRegistryRefs + console/packages/migrate refs-closure-cli。
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CONSOLE="$REPO_ROOT/console"
CLI="$CONSOLE/packages/migrate/dist/refs-closure-cli.js"
fail=0

need_build() {
  [ -f "$CLI" ] || return 0
  local pkg
  for pkg in schema versioning collectors migrate; do
    [ -d "$CONSOLE/packages/$pkg/dist" ] || return 0
  done
  return 1
}

if need_build; then
  echo "refs-closure: dist 缺失，构建 @forge 包..."
  if ! (
    cd "$REPO_ROOT" &&
      { [ -d "$CONSOLE/node_modules" ] || npx --yes pnpm@9.15.9 --dir console install --frozen-lockfile; } &&
      npx --yes pnpm@9.15.9 --dir console --filter @forge/schema build &&
      npx --yes pnpm@9.15.9 --dir console --filter @forge/versioning build &&
      npx --yes pnpm@9.15.9 --dir console --filter @forge/collectors build &&
      npx --yes pnpm@9.15.9 --dir console --filter @forge/migrate build
  ) >/tmp/forge-refs-closure-build.log 2>&1; then
    echo "FAIL: @forge 包构建失败（详见 /tmp/forge-refs-closure-build.log）"
    tail -30 /tmp/forge-refs-closure-build.log 2>/dev/null
    exit 1
  fi
fi

SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT

# 1) 真实仓闸口（assets/ 是 gitignore 嵌套资产仓，CI checkout 无此目录 → 显式 SKIP；本地有则强制）
if [ -d "$REPO_ROOT/assets" ]; then
  node "$CLI" --registry "$REPO_ROOT/forge-registry.json" --assets-root "$REPO_ROOT/assets" >"$SCRATCH/real.txt" 2>&1
  if [ $? -ne 0 ]; then
    echo "FAIL: refs 闭包闸口未过（真实仓）"
    cat "$SCRATCH/real.txt"
    fail=1
  else
    echo "PASS: refs 闭包闸口（真实仓）"
  fi
else
  echo "SKIP: assets/ 未检出（嵌套资产仓不在本仓 checkout）——真实仓闸口跳过，负样本照跑"
fi

make_fixture() {
  local dir="$1"
  mkdir -p "$dir/assets/agents/a" "$dir/assets/skills/s"
  printf '{}\n' > "$dir/assets/skills/s/skill.json"
}

# 2) 负样本：内容引用未进 entry.refs → FAIL
F1="$SCRATCH/missing_refs"
make_fixture "$F1"
printf '{"skills":[{"ref":"skill:s"}]}\n' > "$F1/assets/agents/a/agent.json"
cat > "$F1/registry.json" <<'JSON'
{"entries":{
  "agent:a":{"kind":"agent","truth_files":["agents/a/agent.json"]},
  "skill:s":{"kind":"skill","truth_files":["skills/s/skill.json"]}
}}
JSON
node "$CLI" --registry "$F1/registry.json" --assets-root "$F1/assets" >"$F1/out.txt" 2>&1
if [ $? -ne 0 ] && grep -q 'content refs missing' "$F1/out.txt" && grep -q 'skill:s' "$F1/out.txt"; then
  echo "PASS: negative sample caught (content ref missing from entry.refs)"
else
  echo "FAIL: negative sample NOT caught (content ref missing from entry.refs)"
  cat "$F1/out.txt"
  fail=1
fi

# 3) 负样本：坏 ref 节点（wrappedFileSchema 违规）→ FAIL
F2="$SCRATCH/bad_ref_node"
make_fixture "$F2"
printf '{"skills":[{"ref":"BAD REF"}]}\n' > "$F2/assets/agents/a/agent.json"
cat > "$F2/registry.json" <<'JSON'
{"entries":{
  "agent:a":{"kind":"agent","truth_files":["agents/a/agent.json"]}
}}
JSON
node "$CLI" --registry "$F2/registry.json" --assets-root "$F2/assets" >"$F2/out.txt" 2>&1
if [ $? -ne 0 ] && grep -qi 'schema' "$F2/out.txt" && grep -q 'agent.json' "$F2/out.txt"; then
  echo "PASS: negative sample caught (wrapped schema violation)"
else
  echo "FAIL: negative sample NOT caught (wrapped schema violation)"
  cat "$F2/out.txt"
  fail=1
fi

# 4) 负样本：dangling target → FAIL
F3="$SCRATCH/dangling_target"
make_fixture "$F3"
printf '{"skills":[{"ref":"skill:ghost"}]}\n' > "$F3/assets/agents/a/agent.json"
cat > "$F3/registry.json" <<'JSON'
{"entries":{
  "agent:a":{"kind":"agent","truth_files":["agents/a/agent.json"],"refs":["skill:ghost"]}
}}
JSON
node "$CLI" --registry "$F3/registry.json" --assets-root "$F3/assets" >"$F3/out.txt" 2>&1
if [ $? -ne 0 ] && grep -q 'skill:ghost' "$F3/out.txt" && grep -q 'not found' "$F3/out.txt"; then
  echo "PASS: negative sample caught (dangling ref target)"
else
  echo "FAIL: negative sample NOT caught (dangling ref target)"
  cat "$F3/out.txt"
  fail=1
fi

# 5) 负样本：kind 不匹配（ref 前缀 vs 目标 entry.kind）→ FAIL
F4="$SCRATCH/kind_mismatch"
make_fixture "$F4"
printf '{"skills":[{"ref":"skill:s"}]}\n' > "$F4/assets/agents/a/agent.json"
cat > "$F4/registry.json" <<'JSON'
{"entries":{
  "agent:a":{"kind":"agent","truth_files":["agents/a/agent.json"],"refs":["skill:s"]},
  "skill:s":{"kind":"mcp-endpoint","truth_files":[]}
}}
JSON
node "$CLI" --registry "$F4/registry.json" --assets-root "$F4/assets" >"$F4/out.txt" 2>&1
if [ $? -ne 0 ] && grep -q 'kind mismatch' "$F4/out.txt"; then
  echo "PASS: negative sample caught (ref target kind mismatch)"
else
  echo "FAIL: negative sample NOT caught (ref target kind mismatch)"
  cat "$F4/out.txt"
  fail=1
fi

exit $fail
