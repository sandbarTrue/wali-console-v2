#!/usr/bin/env bash
# auto-register-task.sh — 自动录入任务 + 刷新看板
# 零 token 消耗，任何脚本/子agent/Claude Code 都可以调用
#
# 用法:
#   bash auto-register-task.sh --id "xxx-0225" --name "任务名" --source "搞钱大王 02-25" --priority 80
#   bash auto-register-task.sh --id "xxx-0225" --status completed   # 更新状态
#
# 自动完成: 写 task-queue.json → 更新 TASK.md → 运行 collector → SCP 推远端

SKILL_DIR="/root/.openclaw/workspace/skills/task-manager"
SCRIPTS="$SKILL_DIR/scripts"

MODE="add"  # add 或 update

# 检测是 add 还是 update（有 --status 参数就是 update）
for arg in "$@"; do
  [[ "$arg" == "--status" ]] && MODE="update"
done

if [[ "$MODE" == "add" ]]; then
  echo "[auto-register] 新增任务..."
  bash "$SCRIPTS/add-task.sh" "$@"
else
  echo "[auto-register] 更新任务..."
  bash "$SCRIPTS/update-task.sh" "$@"
fi

EXIT_CODE=$?
if [[ $EXIT_CODE -ne 0 ]]; then
  echo "❌ 任务操作失败 (exit=$EXIT_CODE)"
  exit $EXIT_CODE
fi

echo "[auto-register] 刷新看板..."
bash "$SCRIPTS/refresh-dashboard.sh"

# 通知 event-daemon 触发 scheduler（新任务可能需要自动生成 proposal）
if [[ "$MODE" == "add" ]]; then
  echo "[auto-register] 触发调度..."
  curl -s -X POST http://localhost:3850/schedule 2>/dev/null || true
fi

echo "✅ 任务录入 + 看板刷新完成（零 token 消耗）"
