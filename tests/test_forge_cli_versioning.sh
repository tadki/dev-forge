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


# ---- 资产模型 v2：平台维度 / lib 模式 / files 清单 / list --files ----
# 5) 多文件闭包 fixture：两壳共享 helper；壳 t 声明两平台（multica 主 / claude-code 次）
mkdir -p "$DEVFORGE_ROOT/assets/autopilots/lib"
[ -d "$DEVFORGE_ROOT/assets/.git" ] || git -C "$DEVFORGE_ROOT/assets" init -q
printf 'print("t-main")\n' > "$DEVFORGE_ROOT/assets/autopilots/t.py"
printf 'helper=1\n' > "$DEVFORGE_ROOT/assets/autopilots/lib/helper.py"
cat > "$DEVFORGE_ROOT/forge-registry.json" <<'JSON'
{"entries":{
  "script:t":{"kind":"script","name":"t","truth_files":["t.sh"],"proj_rel":"scripts/t"},
  "autopilot:multi":{"kind":"autopilot","name":"multi","truth_files":["autopilots/t.py","autopilots/lib/helper.py"],"proj_rel":"autopilots/multi","strip_prefix":"autopilots/","run":"python3 {proj}/t.py","platforms":["multica","claude-code"],"primary_platform":"multica"},
  "autopilot:other":{"kind":"autopilot","name":"other","truth_files":["autopilots/lib/helper.py"],"proj_rel":"autopilots/other","strip_prefix":"autopilots/"}
}}
JSON
# 6) resolve 平台维度：主平台 = proj_rel；非主 = proj_rel@<platform>
P1=$("$FORGE" resolve autopilot:multi | jq -r '.projection')
P2=$("$FORGE" resolve autopilot:multi@claude-code | jq -r '.projection')
check "resolve primary coord" "$P1" "$FORGE_PROJECTIONS_ROOT/autopilots/multi"
check "resolve non-primary coord" "$P2" "$FORGE_PROJECTIONS_ROOT/autopilots/multi@claude-code"
[ "$("$FORGE" resolve autopilot:multi@nope 2>/dev/null; echo rc=$?)" = "rc=1" ] && echo "PASS: resolve undeclared platform rejected" || { echo "FAIL: undeclared platform"; fail=1; }

# 7) list --files：派生用量索引（共享件 count=2）
INDEX=$("$FORGE" list --files | grep 'autopilots/lib/helper.py')
echo "$INDEX" | grep -q '2' && echo "PASS: list --files shared count=2" || { echo "FAIL: list --files"; fail=1; }

# 8) get lib:<rel>：文件模式读库（assets 仓需有提交 → HEAD 可达）
( cd "$DEVFORGE_ROOT/assets" && git add -A && git -c user.name=t -c user.email=t@l commit -qm fixture >/dev/null 2>&1 ) || true
LIBC=$("$FORGE" get lib:autopilots/lib/helper.py | jq -r '.content')
check "get lib reads file from assets" "$LIBC" "helper=1"

# 9) 缺失成员显式报错（闭包不完整）
rm -f "$DEVFORGE_ROOT/assets/autopilots/lib/helper.py"
"$FORGE" resolve autopilot:multi >/dev/null 2>&1 && { echo "FAIL: missing member should error"; fail=1; } || echo "PASS: missing member rejected"
printf 'helper=1\n' > "$DEVFORGE_ROOT/assets/autopilots/lib/helper.py"

# 10) 版本树多文件 + 平台指针 + run@platform：claude-code 指针钉 v2 内容，基线跑 v1
TREE2="$HOME/.local/share/dev-forge/versioning/autopilot_multi.git"
git init -q --bare "$TREE2"
WT2=$(mktemp -d); git init -q "$WT2"
printf 'print("base-v1")\n' > "$WT2/t.py"; mkdir -p "$WT2/lib"; printf 'helper=1\n' > "$WT2/lib/helper.py"
( cd "$WT2" && git add -A && git -c user.name=t -c user.email=t@l commit -qm v1 )
H1=$(git -C "$WT2" rev-parse HEAD)
printf 'print("cc-v2")\n' > "$WT2/t.py"
( cd "$WT2" && git add -A && git -c user.name=t -c user.email=t@l commit -qm v2 )
H2=$(git -C "$WT2" rev-parse HEAD)
git -C "$WT2" push -q "$TREE2" "HEAD:refs/heads/projection/claude-code" 2>/dev/null
git -C "$WT2" push -q "$TREE2" "$H1:refs/heads/truth" 2>/dev/null
rm -rf "$WT2"
BASE_OUT=$("$FORGE" run autopilot:multi 2>/dev/null)
check "run baseline = latest truth" "$BASE_OUT" "t-main"
CC_OUT=$("$FORGE" run autopilot:multi@claude-code 2>/dev/null)
check "run @claude-code = pinned pointer" "$CC_OUT" "cc-v2"
[ -f "$FORGE_PROJECTIONS_ROOT/autopilots/multi@claude-code/lib/helper.py" ] && echo "PASS: platform coord materializes closure" || { echo "FAIL: platform coord missing helper"; fail=1; }

# 11) get ref@hash:treePath（多文件历史读）+ files 清单
G=$("$FORGE" get "autopilot:multi@$H2:lib/helper.py")
check "get @hash:path reads member" "$(echo "$G" | jq -r .content)" "helper=1"
check "get @hash carries files list" "$(echo "$G" | jq -r '.files | keys | length')" "2"

# 12) forge tree 漂移口径 = 内容 diff（与 @forge/versioning tree.drift 同口径）
TREE3="$HOME/.local/share/dev-forge/versioning/script_drift.git"
git init -q --bare "$TREE3"
WT3="$SCRATCH/wt3"; mkdir -p "$WT3"; git init -q "$WT3"
printf 'a\n' > "$WT3/f"; ( cd "$WT3" && git add -A && git -c user.name=t -c user.email=t@l commit -qm t1 )
git -C "$WT3" push -q "$TREE3" "HEAD:refs/heads/truth" 2>/dev/null
printf 'b\n' > "$WT3/f"; ( cd "$WT3" && git add -A && git -c user.name=t -c user.email=t@l commit -qm p1 )
git -C "$WT3" push -q "$TREE3" "HEAD:refs/heads/projection/claude-code" 2>/dev/null
TOUT3=$("$FORGE" tree script:drift 2>&1)
echo "$TOUT3" | grep -q "DRIFTED" && echo "PASS: tree marks content drift" || { echo "FAIL: content drift not marked"; echo "$TOUT3"; fail=1; }
# 同内容新提交（提交图分叉，内容一致）→ 不算漂移
printf 'a\n' > "$WT3/f"; ( cd "$WT3" && git add -A && git -c user.name=t -c user.email=t@l commit -qm p2 )
git -C "$WT3" push -q "$TREE3" "HEAD:refs/heads/projection/claude-code" 2>/dev/null
TOUT4=$("$FORGE" tree script:drift 2>&1)
echo "$TOUT4" | grep -q "DRIFTED" && { echo "FAIL: same-content graph divergence should not be DRIFTED"; echo "$TOUT4"; fail=1; } || echo "PASS: same-content graph divergence not drift"

exit $fail
