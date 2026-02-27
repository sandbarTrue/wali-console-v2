#!/bin/bash
# start-all.sh — 一键启动所有服务（带自动重启）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

echo "🚀 启动所有服务..."

# 清理旧 screen
for s in wali-hub event-daemon wali-dev; do
  screen -X -S "$s" quit 2>/dev/null || true
done
sleep 2

# 释放端口
fuser -k 3000/tcp 2>/dev/null || true
fuser -k 3850/tcp 2>/dev/null || true
fuser -k 3900/tcp 2>/dev/null || true
sleep 1

# 启动 Hub (:3900)
screen -dmS wali-hub bash -c "
while true; do
  echo \"[\$(date)] Starting wali-hub...\"
  cd $PROJECT_DIR && node server/hub/index.js 2>&1 | tee -a /tmp/wali-hub.log
  echo \"[\$(date)] wali-hub exited, restarting in 5s...\"
  sleep 5
done
"
echo "  ✅ wali-hub → :3900"
sleep 3

# 启动 event-daemon (:3850)
screen -dmS event-daemon bash -c "
while true; do
  echo \"[\$(date)] Starting event-daemon...\"
  cd $PROJECT_DIR && node server/event-daemon.js 2>&1 | tee -a /tmp/event-daemon.log
  echo \"[\$(date)] event-daemon exited, restarting in 5s...\"
  sleep 5
done
"
echo "  ✅ event-daemon → :3850"
sleep 3

# 启动 Next.js dev (:3000)
screen -dmS wali-dev bash -c "
while true; do
  echo \"[\$(date)] Starting wali-dev...\"
  cd $PROJECT_DIR && npx next dev --port 3000 2>&1 | tee -a /tmp/wali-dev.log
  echo \"[\$(date)] wali-dev exited, restarting in 10s...\"
  sleep 10
done
"
echo "  ✅ wali-dev → :3000"

sleep 5
echo ""
echo "📊 进程状态:"
screen -ls | grep -E "wali-hub|event-daemon|wali-dev" || echo "  ⚠️ 无 screen"
echo ""
echo "🔗 访问地址: http://localhost:3000/dash/"
