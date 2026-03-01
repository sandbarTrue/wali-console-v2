#!/bin/bash
# install-all.sh - 一键安装脚本
# 依次安装 OpenClaw 端和管理端

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(dirname "$SCRIPT_DIR")"

echo "========================================"
echo "PEVN 一键安装脚本"
echo "========================================"
echo "安装目录: $INSTALL_DIR"
echo ""

# 检查是否在正确的目录
if [ ! -f "$INSTALL_DIR/package.json" ]; then
    echo "错误: 未找到 package.json"
    echo "请确保在 wali-console 项目目录中运行此脚本"
    exit 1
fi

# 步骤 1: 安装 OpenClaw 端
echo ""
echo "########################################"
echo "步骤 1/2: 安装 OpenClaw 端"
echo "########################################"
echo ""

if [ -f "$SCRIPT_DIR/install-openclaw.sh" ]; then
    bash "$SCRIPT_DIR/install-openclaw.sh"
else
    echo "错误: 未找到 install-openclaw.sh"
    exit 1
fi

# 步骤 2: 安装管理端
echo ""
echo "########################################"
echo "步骤 2/2: 安装管理端"
echo "########################################"
echo ""

if [ -f "$SCRIPT_DIR/install-console.sh" ]; then
    bash "$SCRIPT_DIR/install-console.sh"
else
    echo "错误: 未找到 install-console.sh"
    exit 1
fi

# 安装完成
echo ""
echo "########################################"
echo "安装完成！"
echo "########################################"
echo ""
echo "安装摘要:"
echo "  ✓ OpenClaw 端目录结构已创建"
echo "  ✓ 配置文件已复制"
echo "  ✓ 管理端依赖已安装"
echo "  ✓ 前端已构建"
echo ""
echo "目录结构:"
echo "  $INSTALL_DIR/"
echo "  ├── config/           # 配置文件"
echo "  ├── vault/            # 任务数据"
echo "  ├── verify/           # 验证截图"
echo "  ├── plans/            # 计划文件"
echo "  ├── reports/          # 报告文件"
echo "  ├── solutions/        # 解决方案"
echo "  ├── .coco/agents/     # SubAgent 配置"
echo "  └── src/              # 前端源码"
echo ""
echo "启动命令:"
echo "  ./scripts/start.sh              # 启动管理端"
echo "  screen -r wali-hub              # 查看前端日志"
echo "  screen -r event-daemon          # 查看 Event Daemon 日志"
echo ""
echo "注意事项:"
echo "  1. 确保已配置飞书 APP 凭据 (FEISHU_APP_ID, FEISHU_APP_SECRET)"
echo "  2. 确保 screen 已安装 (apt-get install screen / yum install screen)"
echo "  3. 首次启动前请检查 openclaw.json 配置"
echo ""
echo "更多信息请查看 README.md"
echo ""
