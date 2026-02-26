#!/bin/bash
# task-complete.sh - 标记任务/子任务完成（程序化强制，不靠记忆）
#
# 用法：
#   task-complete.sh <task_id> <subtask_index>   # 标记第N个子任务完成（1-indexed）
#   task-complete.sh <task_id> --all              # 标记整个任务完成（需所有子任务已完成）
#   task-complete.sh <task_id> --status           # 查看任务当前状态
#
# 规则：
#   1. 有未完成子任务 [ ] 时，不允许标任务为 [完成]
#   2. 标完成后自动触发 collector 刷新看板
#   3. 所有操作记录到日志

set -euo pipefail

TASK_MD="/root/.openclaw/workspace/TASK.md"
LOG_DIR="/root/.openclaw/workspace/logs"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/task-complete.log"

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$LOG_FILE"
    echo "$*"
}

if [ $# -lt 2 ]; then
    echo "用法: task-complete.sh <task_id> <subtask_index|--all|--status>"
    exit 1
fi

TASK_ID="$1"
ACTION="$2"

# 找到任务在 TASK.md 中的位置
TASK_LINE=$(grep -n "^- id: $TASK_ID" "$TASK_MD" | head -1 | cut -d: -f1)
if [ -z "$TASK_LINE" ]; then
    log "❌ 找不到任务 $TASK_ID"
    exit 1
fi

# 找任务标题行（id 行的上一个 ## 行）
TITLE_LINE=$(head -n "$TASK_LINE" "$TASK_MD" | grep -n '^## \[' | tail -1 | cut -d: -f1)
if [ -z "$TITLE_LINE" ]; then
    log "❌ 找不到任务 $TASK_ID 的标题行"
    exit 1
fi

TITLE=$(sed -n "${TITLE_LINE}p" "$TASK_MD" | sed 's/^## \[[^]]*\] //')

# 找下一个任务的起始行（或文件末尾）
NEXT_TASK_LINE=$(tail -n +"$((TITLE_LINE + 1))" "$TASK_MD" | grep -n '^## \[' | head -1 | cut -d: -f1 || true)
if [ -n "$NEXT_TASK_LINE" ]; then
    END_LINE=$((TITLE_LINE + NEXT_TASK_LINE - 1))
else
    END_LINE=$(wc -l < "$TASK_MD")
fi

# 提取任务块
TASK_BLOCK=$(sed -n "${TITLE_LINE},${END_LINE}p" "$TASK_MD")

# 统计子任务
TOTAL_SUBTASKS=$(echo "$TASK_BLOCK" | grep -c '^\- \[[ x]\]' || true)
DONE_SUBTASKS=$(echo "$TASK_BLOCK" | grep -c '^\- \[x\]' || true)
UNDONE_SUBTASKS=$(echo "$TASK_BLOCK" | grep -c '^\- \[ \]' || true)

if [ "$ACTION" = "--status" ]; then
    echo "任务: $TITLE"
    echo "ID: $TASK_ID"
    echo "子任务: $DONE_SUBTASKS/$TOTAL_SUBTASKS 完成"
    CURRENT_STATUS=$(sed -n "${TITLE_LINE}p" "$TASK_MD" | grep -oP '^\## \[\K[^]]+')
    echo "状态: [$CURRENT_STATUS]"
    echo ""
    echo "子任务列表:"
    echo "$TASK_BLOCK" | grep '^\- \[[ x]\]'
    exit 0
fi

if [ "$ACTION" = "--all" ]; then
    # 检查是否有未完成子任务
    if [ "$UNDONE_SUBTASKS" -gt 0 ]; then
        log "❌ 任务 $TASK_ID ($TITLE) 还有 $UNDONE_SUBTASKS 个未完成子任务，不能标完成"
        echo ""
        echo "未完成子任务:"
        echo "$TASK_BLOCK" | grep '^\- \[ \]'
        exit 1
    fi

    # 将 [活跃] 改为 [完成]
    CURRENT_STATUS=$(sed -n "${TITLE_LINE}p" "$TASK_MD" | grep -oP '^\## \[\K[^]]+')
    if [ "$CURRENT_STATUS" = "完成" ]; then
        log "⚠️ 任务 $TASK_ID 已经是完成状态"
        exit 0
    fi

    sed -i "${TITLE_LINE}s/\[${CURRENT_STATUS}\]/[完成]/" "$TASK_MD"
    
    # 更新状态字段
    STATUS_LINE=$(sed -n "${TITLE_LINE},${END_LINE}p" "$TASK_MD" | grep -n '^- 状态:' | head -1 | cut -d: -f1)
    if [ -n "$STATUS_LINE" ]; then
        ACTUAL_STATUS_LINE=$((TITLE_LINE + STATUS_LINE - 1))
        sed -i "${ACTUAL_STATUS_LINE}s/状态: .*/状态: COMPLETED/" "$TASK_MD"
    fi

    log "✅ 任务 $TASK_ID ($TITLE) 标记为完成 ($DONE_SUBTASKS/$TOTAL_SUBTASKS 子任务)"

    # 触发 collector 刷新
    if [ -f /root/.openclaw/workspace/scripts/refresh-dashboard.sh ]; then
        bash /root/.openclaw/workspace/scripts/refresh-dashboard.sh 2>/dev/null &
        log "📊 已触发看板刷新"
    fi

    exit 0
fi

# 标记第 N 个子任务完成
SUBTASK_INDEX="$ACTION"
if ! [[ "$SUBTASK_INDEX" =~ ^[0-9]+$ ]]; then
    echo "❌ 无效的子任务索引: $SUBTASK_INDEX（应为数字或 --all/--status）"
    exit 1
fi

# 找到第 N 个 [ ] 子任务
SUBTASK_LINES=$(echo "$TASK_BLOCK" | grep -n '^\- \[ \]')
TARGET=$(echo "$SUBTASK_LINES" | sed -n "${SUBTASK_INDEX}p")
if [ -z "$TARGET" ]; then
    log "❌ 找不到第 $SUBTASK_INDEX 个未完成子任务（共 $UNDONE_SUBTASKS 个未完成）"
    exit 1
fi

RELATIVE_LINE=$(echo "$TARGET" | cut -d: -f1)
ACTUAL_LINE=$((TITLE_LINE + RELATIVE_LINE - 1))
SUBTASK_TEXT=$(echo "$TARGET" | cut -d: -f2- | sed 's/^- \[ \] //')

# 替换 [ ] 为 [x]
sed -i "${ACTUAL_LINE}s/^\- \[ \]/- [x]/" "$TASK_MD"
log "✅ 子任务完成: $TASK_ID #$SUBTASK_INDEX: $SUBTASK_TEXT"

# 检查是否全部完成
NEW_UNDONE=$((UNDONE_SUBTASKS - 1))
if [ "$NEW_UNDONE" -eq 0 ]; then
    log "🎉 所有子任务完成！可以用 task-complete.sh $TASK_ID --all 标记任务完成"
fi
