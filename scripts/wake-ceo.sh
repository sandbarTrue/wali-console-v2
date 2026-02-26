#!/bin/bash
# wake-ceo.sh — 任务完成后唤醒 Opus (CEO) 的 main session
# 用法: wake-ceo.sh <task_id> <status> [message]
#
# 通过 OpenClaw hooks/wake API 注入系统事件到 main session
# 这样 CEO 立即知道任务完成，可以：
# 1. 验收结果
# 2. 通知投资人
# 3. 启动下一个任务

TASK_ID="${1:-unknown}"
STATUS="${2:-completed}"
MESSAGE="${3:-任务 $TASK_ID 已完成 ($STATUS)}"

GATEWAY_PORT=18789
HOOKS_TOKEN="wali-hooks-2026"

# 构造 wake 消息
WAKE_TEXT="🔔 任务完成通知：${MESSAGE}

请执行 CEO 验收流程：
1. 检查 /tmp/task-done-*.json 获取详情
2. 按 proposals/${TASK_ID}.md 中的验证方案逐项检查
3. 验收通过 → 部署 + 通知投资人
4. 验收失败 → 创建修复任务
5. 检查任务队列，启动下一个任务"

# 发送 wake 请求
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "http://127.0.0.1:${GATEWAY_PORT}/hooks/wake" \
  -H "Authorization: Bearer ${HOOKS_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg text "$WAKE_TEXT" --arg mode "now" '{text: $text, mode: $mode}')")

HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | head -1)

if [ "$HTTP_CODE" = "200" ]; then
  echo "[wake-ceo] ✅ CEO session 已唤醒 (task: $TASK_ID, status: $STATUS)"
else
  echo "[wake-ceo] ❌ 唤醒失败 HTTP $HTTP_CODE: $BODY"
fi
