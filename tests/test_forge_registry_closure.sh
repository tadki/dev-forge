#!/bin/bash
# forge-registry 闭包与清单一致性闸口（资产模型 v2 / 批 F）。
# 硬门禁（FAIL 会挂 CI）：成员存在性 / 闭包覆盖率（.py import / .sh source）/ registry 一致性。
# WARN 级：孤儿（intake 收编候选）；INFO：版本树存在性。
# 实现主体：tests/registry_closure_check.py；本套件再加一个负样本（闭包缺口必须被抓到）。
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fail=0

# 1) 真实仓闸口（assets/ 是 gitignore 嵌套资产仓，CI checkout 无此目录 → 显式 SKIP；本地有则强制）
if [ -d "$REPO_ROOT/assets" ]; then
  python3 "$REPO_ROOT/tests/registry_closure_check.py" \
    "$REPO_ROOT/forge-registry.json" "$REPO_ROOT/assets" >/dev/null 2>&1
  if [ $? -ne 0 ]; then
    echo "FAIL: forge-registry 闭包/成员闸口未过（详见 python3 tests/registry_closure_check.py）"
    fail=1
  else
    echo "PASS: forge-registry 闭包/成员闸口（真实仓）"
  fi
else
  echo "SKIP: assets/ 未检出（嵌套资产仓不在本仓 checkout）——真实仓闸口跳过，负样本照跑"
fi

# 2) 负样本：闭包缺口必须被抓到（合成 registry + 合成 assets，scratch 内）
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT
A="$SCRATCH/assets"
mkdir -p "$A/autopilots/lib"
printf 'from helper import x\n' > "$A/autopilots/main.py"
printf 'x=1\n' > "$A/autopilots/lib/helper.py"
printf '. "$SCRIPT_DIR/lib/missing.sh"\n' > "$A/autopilots/run.sh"
cat > "$SCRATCH/registry.json" <<'JSON'
{"entries":{
  "script:main":{"truth_files":["autopilots/main.py","autopilots/run.sh"],"proj_rel":"scripts/main"}
}}
JSON
# 预期 FAIL：main.py import helper（lib/helper.py）未声明
python3 "$REPO_ROOT/tests/registry_closure_check.py" "$SCRATCH/registry.json" "$A" >"$SCRATCH/out.txt" 2>&1
if grep -q '闭包缺口' "$SCRATCH/out.txt"; then
  echo "PASS: negative sample caught (import not declared)"
else
  echo "FAIL: negative sample NOT caught"
  cat "$SCRATCH/out.txt"
  fail=1
fi

# 3) 正样本：包装 kind（agent）无 proj_rel，包装文件在 assets/agents/ 下必须通过
W="$SCRATCH/wrapped_ok"
mkdir -p "$W/assets/agents/demo"
printf '# demo\n' > "$W/assets/agents/demo/agent.md"
printf '{}\n' > "$W/assets/agents/demo/agent.json"
cat > "$W/registry.json" <<'JSON'
{"entries":{
  "agent:demo":{"kind":"agent","name":"Demo","truth_files":["agents/demo/agent.md","agents/demo/agent.json"],"platforms":["multica"]}
}}
JSON
python3 "$REPO_ROOT/tests/registry_closure_check.py" "$W/registry.json" "$W/assets" >"$W/out.txt" 2>&1
if [ $? -eq 0 ]; then
  echo "PASS: wrapped kind entry accepted without proj_rel"
else
  echo "FAIL: wrapped kind entry rejected"
  cat "$W/out.txt"
  fail=1
fi

# 3b) 孤儿口径：未声明的包装文件按孤儿 WARN 报告
O="$SCRATCH/wrapped_orphan"
mkdir -p "$O/assets/skills/extra"
printf '# extra\n' > "$O/assets/skills/extra/skill.md"
cat > "$O/registry.json" <<'JSON'
{"entries":{}}
JSON
python3 "$REPO_ROOT/tests/registry_closure_check.py" "$O/registry.json" "$O/assets" >"$O/out.txt" 2>&1
if [ $? -eq 0 ] && grep -q '孤儿.*skills/extra/skill.md' "$O/out.txt"; then
  echo "PASS: undeclared wrapped file reported as orphan WARN"
else
  echo "FAIL: undeclared wrapped file NOT reported as orphan WARN"
  cat "$O/out.txt"
  fail=1
fi

# 4) 负样本：包装 entry 的 truth_files 成员缺失必须被抓到
M="$SCRATCH/wrapped_missing"
mkdir -p "$M/assets/agents/demo"
printf '# demo\n' > "$M/assets/agents/demo/agent.md"
cat > "$M/registry.json" <<'JSON'
{"entries":{
  "agent:demo":{"kind":"agent","name":"Demo","truth_files":["agents/demo/agent.md","agents/demo/agent.json"],"platforms":["multica"]}
}}
JSON
python3 "$REPO_ROOT/tests/registry_closure_check.py" "$M/registry.json" "$M/assets" >"$M/out.txt" 2>&1
if [ $? -ne 0 ] && grep -q '成员缺失' "$M/out.txt"; then
  echo "PASS: negative sample caught (wrapped truth_file missing)"
else
  echo "FAIL: negative sample NOT caught (wrapped truth_file missing)"
  cat "$M/out.txt"
  fail=1
fi

# 5) 负样本：非包装 kind 仍必须带 proj_rel
P="$SCRATCH/proj_required"
mkdir -p "$P/assets/scripts"
printf 'echo hi\n' > "$P/assets/scripts/demo.sh"
cat > "$P/registry.json" <<'JSON'
{"entries":{
  "script:demo":{"kind":"script","name":"Demo","truth_files":["scripts/demo.sh"]}
}}
JSON
python3 "$REPO_ROOT/tests/registry_closure_check.py" "$P/registry.json" "$P/assets" >"$P/out.txt" 2>&1
if [ $? -ne 0 ] && grep -q 'proj_rel' "$P/out.txt"; then
  echo "PASS: non-wrapped kind still requires proj_rel"
else
  echo "FAIL: non-wrapped kind missing proj_rel NOT caught"
  cat "$P/out.txt"
  fail=1
fi

exit $fail
