#!/usr/bin/env bash
# coco-task-hook.sh — Coco Hooks 回调脚本
# 在 Coco stop/subagent_stop/post_tool_use/user_prompt_submit 时自动通知 + 记录
#
# 用法: TASK_ID=xxx coco "任务描述"
# Coco hooks 配置会自动调用本脚本
#
# Hook 输入通过 stdin 传入（JSON 格式）

set -euo pipefail

TASK_ID="${TASK_ID:-unknown}"
WEBHOOK_URL="${WEBHOOK_URL:-}"
WORKSPACE="/root/.openclaw/workspace"
TODAY=$(date +%Y-%m-%d)
NOW=$(date '+%Y-%m-%d %H:%M:%S')

mkdir -p "${WORKSPACE}/memory" 2>/dev/null || true

# 读取 stdin（Coco 传入的 Hook 输入 JSON）
HOOK_INPUT_RAW=$(cat 2>/dev/null || true)

# 兜底：空输入视为 {}
if [[ -z "${HOOK_INPUT_RAW//[[:space:]]/}" ]]; then
  HOOK_INPUT_RAW='{}'
fi

HOOK_INPUT=$(python3 - "$HOOK_INPUT_RAW" <<'PY'
import json
import sys

raw = sys.argv[1]
try:
    obj = json.loads(raw)
except Exception:
    obj = {}
print(json.dumps(obj, ensure_ascii=False, separators=(',', ':')))
PY
)

json_get() {
  # $1: key path, e.g. "subagent_name" or "tool.name"; prints empty string on miss
  python3 - "$HOOK_INPUT" "$1" <<'PY'
import json
import sys

data = sys.argv[1]
path = sys.argv[2]
try:
    obj = json.loads(data)
except Exception:
    obj = {}

cur = obj
for part in path.split('.'):
    if isinstance(cur, dict) and part in cur:
        cur = cur[part]
    else:
        cur = None
        break

if cur is None:
    print('')
elif isinstance(cur, (dict, list)):
    print(json.dumps(cur, ensure_ascii=False, separators=(',', ':')))
else:
    print(str(cur))
PY
}

# 解析事件类型
# 优先级: 1) 脚本第一个参数 2) Hook 输入里的 .event 3) 兜底推断
EVENT_TYPE="${1:-}"
[[ -z "$EVENT_TYPE" ]] && EVENT_TYPE="$(json_get 'event')"

if [[ -z "$EVENT_TYPE" ]]; then
  # stop 事件输入通常为 {}；subagent_stop 有 subagent_name
  if [[ -n "$(json_get 'subagent_name')" ]]; then
    EVENT_TYPE="subagent_stop"
  elif [[ -n "$(json_get 'tool_name')" || -n "$(json_get 'tool.name')" ]]; then
    EVENT_TYPE="post_tool_use"
  elif [[ -n "$(json_get 'prompt')" || -n "$(json_get 'user_prompt')" ]]; then
    EVENT_TYPE="user_prompt_submit"
  else
    EVENT_TYPE="stop"
  fi
fi

SUBAGENT_NAME="$(json_get 'subagent_name')"
TOOL_NAME="$(json_get 'tool_name')"
[[ -z "$TOOL_NAME" ]] && TOOL_NAME="$(json_get 'tool.name')"
TOOL_STATUS="$(json_get 'status')"
[[ -z "$TOOL_STATUS" ]] && TOOL_STATUS="$(json_get 'result')"
USER_PROMPT="$(json_get 'prompt')"
[[ -z "$USER_PROMPT" ]] && USER_PROMPT="$(json_get 'user_prompt')"

# === 1. 写 task-done 文件（供 heartbeat 巡检） ===
# 跳过 TASK_ID=unknown 的情况（PEVN 评测等未设置 TASK_ID 的 Coco session）
DONE_FILE="/tmp/task-done-${TASK_ID}.json"
if [[ "$EVENT_TYPE" == "stop" || "$EVENT_TYPE" == "subagent_stop" ]] && [[ "$TASK_ID" != "unknown" ]] && [[ ! "$TASK_ID" =~ ^(eval-|pevn-) ]]; then
  cat > "$DONE_FILE" <<EOF
{
  "task_id": "$TASK_ID",
  "event": "$EVENT_TYPE",
  "timestamp": "$NOW",
  "hook_input": $HOOK_INPUT
}
EOF
else
  if [[ "$TASK_ID" == "unknown" ]]; then
    echo "[coco-task-hook] ⚠️ Skipping task-done for TASK_ID=unknown (no task context)"
  fi
fi

# === 2. 发飞书 webhook 通知（仅完成类事件，且 WEBHOOK_URL 非空才发送） ===
if [[ -n "$WEBHOOK_URL" ]] && [[ "$EVENT_TYPE" == "stop" || "$EVENT_TYPE" == "subagent_stop" ]]; then
  if [[ "$EVENT_TYPE" == "subagent_stop" ]]; then
    MSG="🪝 Coco Hook 通知\n\n任务: ${TASK_ID}\n事件: Subagent 完成 (${SUBAGENT_NAME:-unknown})\n时间: ${NOW}"
  else
    MSG="🪝 Coco Hook 通知\n\n任务: ${TASK_ID}\n事件: Coco 任务完成\n时间: ${NOW}"
  fi

  curl -s -X POST "$WEBHOOK_URL" \
      -H "Content-Type: application/json" \
      -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"${MSG}\"}}" \
      > /dev/null 2>&1 || true
fi

# === 3. 记录到日志 ===
LOG_FILE="${WORKSPACE}/memory/${TODAY}.md"
echo "" >> "$LOG_FILE"
echo "### [${NOW}] Coco Hook: ${EVENT_TYPE}" >> "$LOG_FILE"
echo "- 任务: ${TASK_ID}" >> "$LOG_FILE"
echo "- Hook 输入: \`${HOOK_INPUT}\`" >> "$LOG_FILE"

if [[ "$EVENT_TYPE" == "post_tool_use" ]]; then
  TOOL_LOG="/tmp/coco-tool-use-${TASK_ID}.jsonl"
  echo "{\"timestamp\":\"$NOW\",\"task_id\":\"$TASK_ID\",\"event\":\"post_tool_use\",\"tool_name\":\"${TOOL_NAME:-unknown}\",\"status\":\"${TOOL_STATUS:-unknown}\",\"hook_input\":$HOOK_INPUT}" >> "$TOOL_LOG"
  echo "- 工具调用: ${TOOL_NAME:-unknown} (${TOOL_STATUS:-unknown})" >> "$LOG_FILE"
  echo "- 工具日志: \`${TOOL_LOG}\`" >> "$LOG_FILE"
fi

if [[ "$EVENT_TYPE" == "user_prompt_submit" ]]; then
  PROMPT_LOG="/tmp/coco-user-prompts-${TASK_ID}.jsonl"
  # USER_PROMPT 可能含换行，这里仅在 jsonl 里做 JSON 转义
  USER_PROMPT_JSON=$(python3 - "${USER_PROMPT:-}" <<'PY'
import json
import sys
print(json.dumps(sys.argv[1], ensure_ascii=False))
PY
)
  echo "{\"timestamp\":\"$NOW\",\"task_id\":\"$TASK_ID\",\"event\":\"user_prompt_submit\",\"prompt\":${USER_PROMPT_JSON},\"hook_input\":$HOOK_INPUT}" >> "$PROMPT_LOG"
  echo "- 用户输入日志: \`${PROMPT_LOG}\`" >> "$LOG_FILE"
  
  # 回写 coco_prompt 到 task-queue.json
  PROMPT_FILE="/tmp/coco-task-${TASK_ID}.md"
  if [[ -f "$PROMPT_FILE" ]]; then
    python3 /root/.openclaw/workspace/wali-console/scripts/update-task-field.py \
      --task-id "$TASK_ID" \
      --field "coco_prompt" \
      --value-file "$PROMPT_FILE" 2>&1 | tee -a "$PROMPT_LOG"
  fi
fi

# === 4. 【回写 task-queue.json】完成类事件时追加 execution 记录 ===
TASK_QUEUE_FILE="${WORKSPACE}/task-queue.json"
if [[ "$EVENT_TYPE" == "stop" || "$EVENT_TYPE" == "subagent_stop" ]] && [[ "$TASK_ID" != "unknown" ]] && [[ ! "$TASK_ID" =~ ^(eval-|pevn-) ]]; then
  # 获取 git commit（如果在 git 仓库内）
  GIT_COMMIT=""
  if command -v git &>/dev/null; then
    GIT_COMMIT=$(cd "${WORKSPACE}" 2>/dev/null && git rev-parse --short HEAD 2>/dev/null || echo "")
  fi

  # 获取模型名（从环境变量或默认）
  EXECUTOR_MODEL="${COCO_MODEL:-${MODEL:-unknown}}"
  EXECUTOR_NAME="Coco"
  if [[ "$EVENT_TYPE" == "subagent_stop" && -n "$SUBAGENT_NAME" ]]; then
    EXECUTOR_NAME="Coco/${SUBAGENT_NAME}"
  fi

  # 读取 budget 消耗（如果有）
  BUDGET_LOG="/tmp/coco-budget-${TASK_ID}.json"
  TOKEN_COUNT="0"
  if [[ -f "$BUDGET_LOG" ]]; then
    TOKEN_COUNT=$(python3 -c "import json; d=json.load(open('$BUDGET_LOG')); print(int(d.get('total_tokens', 0)))" 2>/dev/null || echo "0")
  fi

  # 回写 task-queue.json
  python3 - "$TASK_QUEUE_FILE" "$TASK_ID" "$EXECUTOR_NAME" "$EXECUTOR_MODEL" "$GIT_COMMIT" "$TOKEN_COUNT" "$NOW" "$EVENT_TYPE" <<'PYWRITE'
import json
import sys
import os
import fcntl

tq_path = sys.argv[1]
task_id = sys.argv[2]
executor_name = sys.argv[3]
executor_model = sys.argv[4]
git_commit = sys.argv[5]
token_count = sys.argv[6]
now = sys.argv[7]
event_type = sys.argv[8]

if not os.path.exists(tq_path):
    print(f"[coco-task-hook] ⚠️ task-queue.json not found: {tq_path}")
    sys.exit(0)

try:
    with open(tq_path, 'r+', encoding='utf-8') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        data = json.load(f)
        tasks = data.get('tasks', [])

        target = None
        for t in tasks:
            if t.get('id') == task_id:
                target = t
                break

        if target is None:
            print(f"[coco-task-hook] ⚠️ task {task_id} not found in task-queue.json")
            fcntl.flock(f, fcntl.LOCK_UN)
            sys.exit(0)

        # 初始化 executions 数组
        if 'executions' not in target:
            target['executions'] = []

        # 查找最近的 running execution 来计算 duration
        started_at = None
        duration_ms = None
        for e in reversed(target['executions']):
            if e.get('state') == 'running' and e.get('started_at'):
                started_at = e['started_at']
                # 计算耗时
                from datetime import datetime
                try:
                    start = datetime.fromisoformat(started_at.replace('Z', '+00:00'))
                    end = datetime.fromisoformat(now.replace('Z', '+00:00'))
                    duration_ms = int((end - start).total_seconds() * 1000)
                except:
                    pass
                break

        execution = {
            "executor": f"{executor_name} ({executor_model})",
            "started_at": started_at,
            "ended_at": now,
            "state": "completed",
            "commit": git_commit or "N/A",
            "token_count": int(token_count) if token_count else 0,
            "duration_ms": duration_ms,
            "event": event_type
        }
        target['executions'].append(execution)

        # 回写
        f.seek(0)
        f.truncate()
        json.dump(data, f, ensure_ascii=False, indent=2)
        fcntl.flock(f, fcntl.LOCK_UN)
        print(f"[coco-task-hook] ✅ 回写 execution 到 task-queue.json: task={task_id}")
except Exception as e:
    print(f"[coco-task-hook] ❌ 回写失败: {e}")
PYWRITE
fi

echo "[coco-task-hook] ✅ task=${TASK_ID} event=${EVENT_TYPE} done_file=${DONE_FILE}"
