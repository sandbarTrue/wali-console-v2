#!/bin/bash
# setup-agent.sh — 在 OpenClaw 实例上安装瓦力任务系统
# 用法: bash setup-agent.sh [--workspace /path/to/workspace]
set -e

echo "🤖 瓦力任务系统 — Agent 侧安装"
echo "================================"

# ========== 1. 检测环境 ==========
CONSOLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPTS_DIR="${CONSOLE_DIR}/scripts"
SKILL_SRC="${CONSOLE_DIR}/skill"

# 检测 OpenClaw workspace
if [ -n "$1" ] && [ "$1" = "--workspace" ] && [ -n "$2" ]; then
    WORKSPACE="$2"
elif [ -d "$HOME/.openclaw/workspace" ]; then
    WORKSPACE="$HOME/.openclaw/workspace"
elif [ -d "/root/.openclaw/workspace" ]; then
    WORKSPACE="/root/.openclaw/workspace"
else
    echo "❌ 未找到 OpenClaw workspace，请指定: bash setup-agent.sh --workspace /path/to/workspace"
    exit 1
fi

echo "📁 OpenClaw workspace: $WORKSPACE"
echo "📁 Console 目录: $CONSOLE_DIR"
echo "📁 脚本目录: $SCRIPTS_DIR"
echo ""

# 检测 Node.js
if ! command -v node &>/dev/null; then
    # 尝试常见路径
    if [ -f "/root/.nvm/versions/node/v24.10.0/bin/node" ]; then
        export PATH="/root/.nvm/versions/node/v24.10.0/bin:$PATH"
    else
        echo "⚠️ Node.js 未找到，部分功能可能不可用"
    fi
fi

# ========== 2. 安装 Skill ==========
echo "📦 安装 Skill..."
SKILL_DIR="${WORKSPACE}/skills/wali-task-engine"
mkdir -p "$SKILL_DIR"

# 生成 SKILL.md（替换路径占位符）
sed \
    -e "s|{{SCRIPTS_DIR}}|${SCRIPTS_DIR}|g" \
    -e "s|{{CONSOLE_DIR}}|${CONSOLE_DIR}|g" \
    "${SKILL_SRC}/SKILL.md" > "${SKILL_DIR}/SKILL.md"

echo "  ✅ Skill 安装到: ${SKILL_DIR}/SKILL.md"

# ========== 3. 更新 TOOLS.md ==========
echo "📝 更新 TOOLS.md..."
TOOLS_FILE="${WORKSPACE}/TOOLS.md"

if [ ! -f "$TOOLS_FILE" ]; then
    echo "# TOOLS.md - Local Notes" > "$TOOLS_FILE"
    echo "" >> "$TOOLS_FILE"
fi

# 幂等检查
if grep -q "瓦力任务系统" "$TOOLS_FILE" 2>/dev/null; then
    echo "  ⏭️ TOOLS.md 已包含任务系统配置，跳过"
else
    echo "" >> "$TOOLS_FILE"
    sed \
        -e "s|{{CONSOLE_DIR}}|${CONSOLE_DIR}|g" \
        -e "s|{{SCRIPTS_DIR}}|${SCRIPTS_DIR}|g" \
        -e "s|{{SKILL_DIR}}|${SKILL_DIR}|g" \
        "${CONSOLE_DIR}/templates/tools-snippet.md" >> "$TOOLS_FILE"
    echo "  ✅ TOOLS.md 已追加任务系统配置"
fi

# ========== 4. 启动后台服务 ==========
echo "🚀 启动后台服务..."

# stats-collector
if screen -ls 2>/dev/null | grep -q "wali-collector"; then
    echo "  ⏭️ wali-collector 已在运行"
else
    if [ -f "${CONSOLE_DIR}/server/stats-collector.js" ]; then
        screen -dmS wali-collector bash -c "export PATH=/root/.nvm/versions/node/v24.10.0/bin:\$PATH; cd ${CONSOLE_DIR} && node server/stats-collector.js 2>&1 | tee /tmp/wali-collector.log"
        echo "  ✅ wali-collector 已启动"
    else
        echo "  ⚠️ stats-collector.js 不存在，跳过"
    fi
fi

# event-daemon
if screen -ls 2>/dev/null | grep -q "wali-daemon"; then
    echo "  ⏭️ wali-daemon 已在运行"
elif screen -ls 2>/dev/null | grep -q "event-daemon"; then
    echo "  ⏭️ event-daemon 已在运行（旧名称）"
else
    if [ -f "${CONSOLE_DIR}/server/event-daemon.js" ]; then
        screen -dmS wali-daemon bash -c "export PATH=/root/.nvm/versions/node/v24.10.0/bin:\$PATH; cd ${CONSOLE_DIR} && node server/event-daemon.js 2>&1 | tee /tmp/wali-daemon.log"
        echo "  ✅ wali-daemon 已启动"
    else
        echo "  ⚠️ event-daemon.js 不存在，跳过"
    fi
fi

# ========== 5. 注册 Cron ==========
echo "⏰ 注册 Cron..."

# task-patrol 每 5 分钟
PATROL_CRON="*/5 * * * * bash ${SCRIPTS_DIR}/task-patrol.sh >> /tmp/task-patrol.log 2>&1"
if crontab -l 2>/dev/null | grep -q "task-patrol"; then
    echo "  ⏭️ task-patrol cron 已存在"
else
    (crontab -l 2>/dev/null; echo "$PATROL_CRON") | crontab -
    echo "  ✅ task-patrol cron 已注册（每5分钟）"
fi

# @reboot 自启动
REBOOT_LINE="@reboot sleep 30 && bash ${CONSOLE_DIR}/setup-agent.sh --workspace ${WORKSPACE} >> /tmp/wali-setup-reboot.log 2>&1"
if crontab -l 2>/dev/null | grep -q "setup-agent.sh"; then
    echo "  ⏭️ @reboot 自启动已存在"
else
    (crontab -l 2>/dev/null; echo "$REBOOT_LINE") | crontab -
    echo "  ✅ @reboot 自启动已注册"
fi

# ========== 6. 验证 ==========
echo ""
echo "🔍 验证安装..."
PASS=0
FAIL=0

# Skill 文件
if [ -f "${SKILL_DIR}/SKILL.md" ]; then
    echo "  ✅ Skill 文件存在"
    PASS=$((PASS+1))
else
    echo "  ❌ Skill 文件缺失"
    FAIL=$((FAIL+1))
fi

# TOOLS.md 包含任务系统
if grep -q "瓦力任务系统" "$TOOLS_FILE" 2>/dev/null; then
    echo "  ✅ TOOLS.md 已更新"
    PASS=$((PASS+1))
else
    echo "  ❌ TOOLS.md 未更新"
    FAIL=$((FAIL+1))
fi

# 脚本可执行
if [ -x "${SCRIPTS_DIR}/task-guard.sh" ]; then
    echo "  ✅ 脚本可执行"
    PASS=$((PASS+1))
else
    echo "  ⚠️ 脚本权限需要修复"
    chmod +x "${SCRIPTS_DIR}"/*.sh "${SCRIPTS_DIR}"/*.py 2>/dev/null
    echo "  ✅ 已修复脚本权限"
    PASS=$((PASS+1))
fi

# Cron 注册
if crontab -l 2>/dev/null | grep -q "task-patrol"; then
    echo "  ✅ Cron 已注册"
    PASS=$((PASS+1))
else
    echo "  ❌ Cron 未注册"
    FAIL=$((FAIL+1))
fi

echo ""
echo "================================"
echo "📊 安装结果: ${PASS}/$((PASS+FAIL)) 通过"
if [ $FAIL -eq 0 ]; then
    echo "✅ 安装成功！"
    echo ""
    echo "下次 OpenClaw 新 session 启动时："
    echo "  - TOOLS.md 会自动加载任务系统规则"
    echo "  - 任务相关操作会触发 wali-task-engine Skill"
    echo ""
    echo "常用命令："
    echo "  添加任务: bash ${SCRIPTS_DIR}/auto-register-task.sh \"任务名\""
    echo "  查看队列: bash ${SCRIPTS_DIR}/task-queue.sh list"
    echo "  守卫检查: bash ${SCRIPTS_DIR}/task-guard.sh"
else
    echo "❌ 安装有 ${FAIL} 项失败，请检查上方日志"
fi
