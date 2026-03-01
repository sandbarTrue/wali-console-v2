#!/bin/bash
# install-openclaw.sh - OpenClaw 端安装脚本
# 创建 PEVN 所需的目录结构和配置

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(dirname "$SCRIPT_DIR")"

echo "========================================"
echo "OpenClaw 端安装脚本"
echo "========================================"
echo "安装目录: $INSTALL_DIR"
echo ""

# 创建目录结构
echo "[1/4] 创建目录结构..."

DIRS=(
    "config"
    "vault"
    "verify/screenshots"
    "verify/baselines"
    "plans"
    "reports"
    "solutions"
    ".coco/agents"
)

for dir in "${DIRS[@]}"; do
    full_path="$INSTALL_DIR/$dir"
    if [ -d "$full_path" ]; then
        echo "  ✓ $dir (已存在)"
    else
        mkdir -p "$full_path"
        echo "  ✓ $dir (已创建)"
    fi
done

# 复制配置文件
echo ""
echo "[2/4] 复制配置文件..."

CONFIG_FILES=(
    "config/agent-priority.json"
    "config/policy-rules.json"
)

for file in "${CONFIG_FILES[@]}"; do
    src="$INSTALL_DIR/$file"
    # 检查源文件是否存在（从模板复制或已存在）
    if [ -f "$src" ]; then
        echo "  ✓ $file (已存在，保留)"
    else
        echo "  ⚠ $file (源文件不存在，跳过)"
    fi
done

# 复制 SubAgent 配置
echo ""
echo "[3/4] 复制 SubAgent 配置..."

AGENT_SRC_DIR="$INSTALL_DIR/.coco/agents"
if [ -d "$AGENT_SRC_DIR" ]; then
    AGENT_FILES=("$AGENT_SRC_DIR"/*.md)
    if [ -f "${AGENT_FILES[0]}" ]; then
        echo "  ✓ 发现 ${#AGENT_FILES[@]} 个 SubAgent 配置"
        for f in "${AGENT_FILES[@]}"; do
            echo "    - $(basename "$f")"
        done
    else
        echo "  ⚠ .coco/agents/ 目录为空"
    fi
else
    echo "  ⚠ .coco/agents/ 目录不存在"
fi

# 检查 openclaw.json
echo ""
echo "[4/4] 检查 OpenClaw 配置..."

if [ -f "$INSTALL_DIR/openclaw.json" ]; then
    echo "  ✓ openclaw.json (已存在)"
else
    echo "  ⚠ openclaw.json (不存在，运行时创建)"
fi

echo ""
echo "========================================"
echo "安装完成！"
echo "========================================"
echo ""
echo "目录结构:"
echo "  $INSTALL_DIR/"
echo "  ├── config/           # 配置文件"
echo "  ├── vault/            # 任务数据"
echo "  ├── verify/           # 验证截图"
echo "  ├── plans/            # 计划文件"
echo "  ├── reports/          # 报告文件"
echo "  ├── solutions/        # 解决方案"
echo "  └── .coco/agents/     # SubAgent 配置"
echo ""
echo "下一步:"
echo "  1. 运行 scripts/install-console.sh 安装管理端"
echo "  2. 或运行 scripts/install-all.sh 一键安装"
echo ""
