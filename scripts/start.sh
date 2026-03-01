#!/bin/bash
# start.sh - 启动管理端
# 自动生成于 install-console.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(dirname "$SCRIPT_DIR")"

echo "========================================"
echo "启动管理端"
echo "========================================"
echo ""

# 检查 screen 是否安装
if ! command -v screen &> /dev/null; then
    echo "错误: screen 未安装"
    echo "请先安装 screen:"
    echo "  Ubuntu/Debian: sudo apt-get install screen"
    echo "  CentOS/RHEL:   sudo yum install screen"
    exit 1
fi

# 启动前端 (Next.js)
echo "[1/2] 启动前端服务 (Next.js :3800)..."
if screen -list | grep -q "wali-hub"; then
    echo "  wali-hub 已存在，先停止..."
    screen -S wali-hub -X quit 2>/dev/null || true
    sleep 1
fi
screen -dmS wali-hub bash -c "cd $INSTALL_DIR && npm start"
echo "  ✓ 前端已启动"

# 启动 Event Daemon
echo ""
echo "[2/2] 启动 Event Daemon (:3850, WebSocket :3851)..."
if screen -list | grep -q "event-daemon"; then
    echo "  event-daemon 已存在，先停止..."
    screen -S event-daemon -X quit 2>/dev/null || true
    sleep 1
fi
# 从 openclaw.json 读取 secret
FEISHU_APP_SECRET=$(node -e "const c=require('/root/.openclaw/openclaw.json'); console.log(c.channels?.feishu?.appSecret || '')" 2>/dev/null)
export FEISHU_APP_SECRET
screen -dmS event-daemon bash -c "FEISHU_APP_SECRET='$FEISHU_APP_SECRET' node $INSTALL_DIR/server/event-daemon.js"
echo "  ✓ Event Daemon 已启动"

echo ""
echo "========================================"
echo "管理端启动完成"
echo "========================================"
echo ""
echo "服务状态:"
echo "  前端:        http://localhost:3800"
echo "  Event API:   http://localhost:3850"
echo "  WebSocket:   ws://localhost:3851"
echo ""
echo "查看日志:"
echo "  screen -r wali-hub        # 前端日志"
echo "  screen -r event-daemon    # Event Daemon 日志"
echo ""
echo "停止服务:"
echo "  screen -S wali-hub -X quit"
echo "  screen -S event-daemon -X quit"
echo ""
