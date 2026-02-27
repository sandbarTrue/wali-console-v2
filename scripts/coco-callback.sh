#!/bin/bash
# coco-callback.sh — Coco 完成后回调 scheduler
# 用法: coco-callback.sh <task_id> <execution_id> <exit_code> [log_file]

TASK_ID="$1"
EXEC_ID="$2"
EXIT_CODE="$3"
LOG_FILE="${4:-}"
DAEMON_URL="http://127.0.0.1:3850"

if [ -z "$TASK_ID" ] || [ -z "$EXEC_ID" ]; then
    echo "Usage: coco-callback.sh <task_id> <execution_id> <exit_code> [log_file]"
    exit 1
fi

SUCCESS="true"
if [ "$EXIT_CODE" != "0" ]; then
    SUCCESS="false"
fi

# 提取 git diff 信息
DIFF_STAT=""
if command -v git &>/dev/null; then
    DIFF_STAT=$(cd /root/.openclaw/workspace 2>/dev/null && git diff --stat HEAD~1 2>/dev/null | tail -1 || echo "")
fi

# 提取日志最后几行
LOG_TAIL=""
if [ -n "$LOG_FILE" ] && [ -f "$LOG_FILE" ]; then
    LOG_TAIL=$(tail -20 "$LOG_FILE" 2>/dev/null | head -10)
fi

echo "[coco-callback] Task=$TASK_ID Exec=$EXEC_ID Exit=$EXIT_CODE Success=$SUCCESS"

# 通知 event-daemon
curl -s -X POST "$DAEMON_URL/event" \
    -H "Content-Type: application/json" \
    -d "{
        \"type\": \"execution.complete\",
        \"task_id\": \"$TASK_ID\",
        \"execution_id\": \"$EXEC_ID\",
        \"success\": $SUCCESS,
        \"exit_code\": $EXIT_CODE,
        \"diff_stat\": \"$DIFF_STAT\"
    }" || echo "[coco-callback] Warning: Failed to notify daemon"

echo "[coco-callback] Done"
