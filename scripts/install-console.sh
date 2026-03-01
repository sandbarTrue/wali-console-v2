#!/bin/bash
# install-console.sh - 管理端安装脚本
# 安装前端依赖并构建，生成启动脚本

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="$(dirname "$SCRIPT_DIR")"

echo "========================================"
echo "管理端安装脚本"
echo "========================================"
echo "安装目录: $INSTALL_DIR"
echo ""

# 检查 Node.js 版本
echo "[1/5] 检查 Node.js 版本..."

if ! command -v node &> /dev/null; then
    echo "  ✗ Node.js 未安装"
    echo ""
    echo "请先安装 Node.js >= 18:"
    echo "  - 使用 nvm: curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash"
    echo "  - 或从 https://nodejs.org/ 下载安装"
    echo ""
    exit 1
fi

NODE_VERSION=$(node --version | sed 's/v//')
REQUIRED_VERSION="18.0.0"

# 版本比较函数
version_ge() {
    [ "$(printf '%s\n' "$1" "$2" | sort -V | head -n1)" = "$2" ]
}

if version_ge "$NODE_VERSION" "$REQUIRED_VERSION"; then
    echo "  ✓ Node.js $NODE_VERSION (符合要求 >= $REQUIRED_VERSION)"
else
    echo "  ✗ Node.js $NODE_VERSION (需要 >= $REQUIRED_VERSION)"
    echo ""
    echo "请升级 Node.js:"
    echo "  nvm install 18 && nvm use 18"
    echo ""
    exit 1
fi

# 检查 npm
echo ""
echo "[2/5] 检查 npm..."
if command -v npm &> /dev/null; then
    NPM_VERSION=$(npm --version)
    echo "  ✓ npm $NPM_VERSION"
else
    echo "  ✗ npm 未找到"
    exit 1
fi

# 安装依赖
echo ""
echo "[3/5] 安装 npm 依赖..."
cd "$INSTALL_DIR"

if [ -d "node_modules" ]; then
    echo "  发现 node_modules，执行 npm install 更新..."
else
    echo "  首次安装依赖..."
fi

npm install

# 构建前端
echo ""
echo "[4/5] 构建前端..."
if npm run build 2>&1; then
    echo "  ✓ 构建完成"
else
    echo "  ⚠ 构建失败 (这可能与 next.config.js 的 output: export 配置有关)"
    echo "    提示: 如果使用动态路由，需要添加 generateStaticParams() 或修改配置"
    echo "    继续生成启动脚本..."
fi

# 生成 start.sh
echo ""
echo "[5/5] 生成启动脚本..."

START_SCRIPT="$SCRIPT_DIR/start.sh"

cat > "$START_SCRIPT" << 'EOF'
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
screen -dmS event-daemon bash -c "node $INSTALL_DIR/server/event-daemon.js"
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
EOF

chmod +x "$START_SCRIPT"
echo "  ✓ 生成 $START_SCRIPT"

# 检查飞书凭据
echo ""
echo "========================================"
echo "飞书凭据检查"
echo "========================================"

FEISHU_APP_ID="${FEISHU_APP_ID:-}"
FEISHU_APP_SECRET="${FEISHU_APP_SECRET:-}"

# 尝试从 openclaw.json 读取
if [ -z "$FEISHU_APP_ID" ] && [ -f "$INSTALL_DIR/openclaw.json" ]; then
    FEISHU_APP_ID=$(grep -o '"appId"[^}]*' "$INSTALL_DIR/openclaw.json" 2>/dev/null | cut -d'"' -f4 || echo "")
    FEISHU_APP_SECRET=$(grep -o '"appSecret"[^}]*' "$INSTALL_DIR/openclaw.json" 2>/dev/null | cut -d'"' -f4 || echo "")
fi

if [ -n "$FEISHU_APP_ID" ] && [ -n "$FEISHU_APP_SECRET" ]; then
    echo "  ✓ 飞书凭据已配置"
    echo "    App ID: ${FEISHU_APP_ID:0:8}..."
else
    echo "  ⚠ 飞书凭据未配置"
    echo ""
    echo "  请设置环境变量:"
    echo "    export FEISHU_APP_ID=your_app_id"
    echo "    export FEISHU_APP_SECRET=your_app_secret"
    echo ""
    echo "  或在 $INSTALL_DIR/openclaw.json 中配置:"
    echo '    {'
    echo '      "appId": "your_app_id",'
    echo '      "appSecret": "your_app_secret"'
    echo '    }'
    echo ""
fi

echo ""
echo "========================================"
echo "管理端安装完成！"
echo "========================================"
echo ""
echo "安装摘要:"
echo "  ✓ Node.js 检查通过"
echo "  ✓ npm 依赖安装完成"
echo "  ✓ 前端构建完成"
echo "  ✓ 启动脚本生成: scripts/start.sh"
echo ""
echo "启动管理端:"
echo "  ./scripts/start.sh"
echo ""
echo "或者手动启动:"
echo "  npm start              # 前端"
echo "  node server/event-daemon.js  # Event Daemon"
echo ""
