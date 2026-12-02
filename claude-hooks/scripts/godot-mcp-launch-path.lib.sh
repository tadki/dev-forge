#!/usr/bin/env bash
# SEE-1686 PR-d3 (拆库一期 S4, SEE-1675 §4): godot-mcp launch 工具路径解析库
# （hooks 共用）。
#
# 拆库一期后 launch 控制面的唯一生效落点是独立规范检出 ~/tools/godot-mcp
# （跟踪 release 分支，经 repo-sync 自动同步）。本库只认规范检出，不再解析
# 宿主树内的子模块挂载 addons/godot_mcp/launch——规范检出缺失时返回 1、
# 不输出任何子模块路径，并在 stderr 告警（方案 V-16/V-45 判别性测试 5；
# 一期不删除子模块路径本身，只是钩子不再使用它）。
# 历史注：T3 期为「submodule 内、兜底 .dev/godot-mcp/launch」双落点，T5-F
# 删兜底改 submodule 单落点；本期把落点从子模块挂载搬到规范检出。
# 第二参数（宿主 root）仅为既有 4 处调用的形式兼容保留（方案 V-04），
# 解析不再使用它——工具链自身经 --worktree/--project-godot 等显式参数定位宿主。
#
# 用法：source 本文件后调用 mcp_launch_script <name> [宿主root]，
# 输出可执行文件路径；解析不到返回 1。
# 测试/沙箱经 GODOT_MCP_CANONICAL_ROOT 覆盖规范检出根（与日检 H 维同源，
# toolchain_daily_check.py CANONICAL_GODOT_MCP_ROOT）。

mcp_launch_dir() {
    local canonical_root="${GODOT_MCP_CANONICAL_ROOT:-$HOME/tools/godot-mcp}"
    local dir="$canonical_root/launch"
    if [ -d "$dir" ]; then
        printf '%s\n' "$dir"
    else
        printf 'mcp_launch_script: 规范检出缺失 (%s) — launch 工具只认规范检出，不回退子模块路径\n' "$dir" >&2
        return 1
    fi
}

mcp_launch_script() {
    local name="$1" dir
    dir="$(mcp_launch_dir)" || return 1
    if [ -x "$dir/$name" ]; then
        printf '%s\n' "$dir/$name"
        return 0
    fi
    return 1
}
