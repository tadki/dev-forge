#!/usr/bin/env bash
# test_see954_synthetic_divergence_rebase.sh
# SEE-954 引入的 §B auto-rebase 在 SEE-1725 按 merge-commit 收尾模型退役：
# 会话启动（repo-checkout align）绝不再 rebase／merge／force 共享分支，开发中
# 不跟默认分支，收尾统一由 reconcile-working-branch.sh（merge + 普通推送）承担。
#
# 本套件保留 SEE-954 的 divergence 场景框架，断言改为退役契约：
#   #1 DIVERGE-NONOVERLAP   默认分支前进（非重叠）→ align 后 origin/<wb> 不变、
#                           零 push/rebase/merge 调用、HEAD 对齐 origin/<wb>。
#   #2 DIVERGE-CONFLICT     默认分支与 wb 在同一文件分叉（原 §B 冲突形态）→
#                           align 仍成功、wb 不变、无 metadata 钉、无冲突提示。
#   #3 CONCURRENT-WINNER    另一 agent 已推进 origin/<wb> → align 只对齐该 tip，
#                           不覆盖、不改写、不 force（winner 提交完整保留）。
#
# 纯 bash + git fixture；不触网、不写生产状态。
set -u
PASS=0; FAIL=0
ok(){ echo "  PASS: $1"; PASS=$((PASS+1)); }
no(){ echo "  FAIL: $1"; FAIL=$((FAIL+1)); }
fin(){ echo; echo "=== RESULTS ==="; echo "PASS: $PASS"; echo "FAIL: $FAIL"; [ "$FAIL" -eq 0 ]; }

REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOOK="$REPO/claude-hooks/scripts/repo-checkout.sh"
SBOX=$(mktemp -d)
trap 'rm -rf "$SBOX"' EXIT
export TEMP="$SBOX"

# helper lib 提取（output_hint … align_agent_branch_to_working_branch）
end_line=$(grep -n '^try_auto_create_shared_branch()' "$HOOK" | head -1 | cut -d: -f1)
sed -n "8,$((end_line-1))p" "$HOOK" > "$SBOX/lib.sh"

WB="feature/see954-test"
SENTINEL="$SBOX/sentinel.log"
REAL_GIT="$(command -v git)"
mkdir -p "$SBOX/bin"
cat > "$SBOX/bin/git" <<EOF
#!/bin/bash
sub=""; skip=""
for a in "\$@"; do
  if [ -n "\$skip" ]; then skip=""; continue; fi
  case "\$a" in
    -C|-c|--git-dir|--work-tree|--namespace) skip=1; continue ;;
    -*) continue ;;
    *) sub="\$a"; break ;;
  esac
done
case "\$sub" in
  push|rebase|merge) printf '%s\\n' "\$sub \$*" >> "$SENTINEL" ;;
esac
exec "$REAL_GIT" "\$@"
EOF
chmod +x "$SBOX/bin/git"

# build_fixture <name> <mode: overlap|plain>
#   返回 work 路径（agent 分支跟踪 origin/<wb>）。所有推送都在 seed 内完成
#   （wb 及其可选冲突提交 = 另一 agent 的产物；master 前进及可选冲突提交），
#   work clone 只跟踪 origin/<wb>，保证 align 场景不依赖 work 内的本地提交。
# 注意：local 声明必须逐行拆开——同一 local 语句内的自引用在 set -u 下判 unbound
# （曾致 fixture 构建失败后场景代码落在测试进程 cwd 上执行）。
build_fixture() {
  local name="$1"
  local mode="$2"
  local root="$SBOX/$name"
  local origin="$root/origin.git"
  local seed="$root/seed"
  local work="$root/work"
  git init -q --bare -b master "$origin"
  git clone -q "$origin" "$seed"
  (
    cd "$seed"
    git config user.email qa@see954.test; git config user.name "SEE954 QA"
    echo base > base.txt && git add base.txt && git commit -qm base
    git push -q origin master
    git checkout -qb "$WB"
    echo agent-only > agent.txt && git add agent.txt && git commit -qm "agent commit on wb"
    if [ "$mode" = "overlap" ]; then
      echo "agent-line" > conflict.txt && git add conflict.txt && git commit -qm "agent conflict change"
    fi
    git push -q origin "$WB"
    git checkout -q master
    echo master-only > master.txt && git add master.txt && git commit -qm "master advanced (divergence)"
    if [ "$mode" = "overlap" ]; then
      echo "master-line" > conflict.txt && git add conflict.txt && git commit -qm "master conflict change"
    fi
    git push -q origin master
  )
  rm -rf "$seed"
  git clone -q "$origin" "$work"
  (
    cd "$work"
    git config user.email qa@see954.test; git config user.name "SEE954 QA"
    git checkout -q -b agent/see1725 "origin/$WB"
    git branch -u "origin/$WB" agent/see1725 >/dev/null 2>&1
  )
  echo "$work"
}

run_align() {
  local work="$1"
  ( set +u; export PATH="$SBOX/bin:$PATH"; source "$SBOX/lib.sh"; cd "$work"; \
    align_agent_branch_to_working_branch "$work" "$WB" "SUCCESS_HINT" )
}

check_invariants() {  # <label> <work> <wb-sha-before>
  local label="$1" work="$2" before="$3"
  local after
  after=$(git -C "$work" rev-parse "origin/$WB")
  [ "$after" = "$before" ] && ok "$label: origin/<wb> 未被改写" \
                           || no "$label: origin/<wb> 被改写 ($before -> $after)"
  if grep -qE '^(push|rebase|merge) ' "$SENTINEL"; then
    no "$label: 出现 push/rebase/merge 调用: $(head -2 "$SENTINEL")"
  else
    ok "$label: 零 push/rebase/merge 调用"
  fi
  [ "$(git -C "$work" rev-parse HEAD)" = "$after" ] && ok "$label: HEAD 对齐 origin/<wb>" \
                                                    || no "$label: HEAD 未对齐"
}

echo "=== SEE-954 §B retirement (SEE-1725): divergence scenarios keep wb untouched ==="

echo "#1 — divergence (non-overlapping default-branch advance)"
: > "$SENTINEL"
W1=$(build_fixture d1 plain)
if [ -z "$W1" ] || [ ! -d "$W1" ]; then
  no "#1 fixture 构建失败（中止场景）"
else
B1=$(git -C "$W1" rev-parse "origin/$WB")
OUT=$(run_align "$W1")
RC1=$?
[ "$RC1" -eq 0 ] && printf '%s' "$OUT" | grep -q "SUCCESS_HINT" \
  && ok "#1 align 成功且发出 success hint" \
  || no "#1 align 未成功/无 success hint (rc=$RC1)"
check_invariants "#1" "$W1" "$B1"
fi

echo "#2 — divergence (overlapping change: historical §B conflict shape)"
: > "$SENTINEL"
W2=$(build_fixture d2 overlap)
if [ -z "$W2" ] || [ ! -d "$W2" ]; then
  no "#2 fixture 构建失败（中止场景）"
else
B2=$(git -C "$W2" rev-parse "origin/$WB")
OUT=$(run_align "$W2")
RC2=$?
[ "$RC2" -eq 0 ] && printf '%s' "$OUT" | grep -q "SUCCESS_HINT" \
  && ok "#2 冲突形态 align 仍成功（无 §B 冲突路径）" \
  || no "#2 冲突形态 align 失败 (rc=$RC2)"
check_invariants "#2" "$W2" "$B2"
fi

echo "#3 — concurrent winner already advanced origin/<wb>"
: > "$SENTINEL"
W3=$(build_fixture d3 plain)
if [ -z "$W3" ] || [ ! -d "$W3" ]; then
  no "#3 fixture 构建失败（中止场景）"
else
(
  cd "$W3" || exit 1
  git checkout -q "$WB"
  echo winner > winner.txt && git add winner.txt && git commit -qm "concurrent winner"
  git push -q origin "$WB"
  git checkout -q agent/see1725
) || { no "#3 winner 预置失败"; fin; exit 1; }
WIN=$(git -C "$W3" rev-parse "origin/$WB")
OUT=$(run_align "$W3")
RC3=$?
[ "$RC3" -eq 0 ] && ok "#3 align 成功" || no "#3 align 失败 (rc=$RC3)"
git -C "$W3" fetch -q origin 2>/dev/null
[ "$(git -C "$W3" rev-parse "origin/$WB")" = "$WIN" ] \
  && ok "#3 winner tip 完整保留（无 force 覆盖）" \
  || no "#3 winner tip 被改写"
grep -qE '^(push|force)' "$SENTINEL" && no "#3 出现 push 调用" || ok "#3 零 push 调用"
[ "$(git -C "$W3" rev-parse HEAD)" = "$WIN" ] && ok "#3 HEAD 对齐 winner tip" \
                                              || no "#3 HEAD 未对齐 winner tip"
fi

fin
