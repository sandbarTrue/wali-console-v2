#!/bin/bash
# verify-runner.sh — L2-3 自动验证执行器
# 用法: verify-runner.sh <task_id>
#
# 封装 verify.sh 调用，将结果写入 task-queue.json 的执行记录
# 被 scheduler.js 的 triggerAutoVerify() 调用

set -euo pipefail

TASK_ID="${1:-}"

if [ -z "$TASK_ID" ]; then
    echo "Usage: verify-runner.sh <task_id>"
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE="/root/.openclaw/workspace"
RESULT_DIR="/tmp/verify-results/${TASK_ID}"

echo "[L2-3] Starting auto-verify for task: $TASK_ID"
echo "=========================================="

# 调用 verify.sh 执行验证
if bash "$SCRIPT_DIR/verify.sh" "$TASK_ID"; then
    VERIFY_STATUS="passed"
    echo "[L2-3] ✅ Verify passed for $TASK_ID"
else
    VERIFY_STATUS="failed"
    echo "[L2-3] ❌ Verify failed for $TASK_ID"
fi

# 读取验证结果
RESULT_FILE="$RESULT_DIR/result.json"
if [ -f "$RESULT_FILE" ]; then
    # 更新 task-queue.json
    python3 << PYEOF
import json

queue_file = '$WORKSPACE/task-queue.json'
task_id = '$TASK_ID'
result_file = '$RESULT_FILE'
verify_status = '$VERIFY_STATUS'

try:
    with open(result_file, 'r') as f:
        verify_result = json.load(f)
except Exception as e:
    print(f"Warning: Failed to read verify result: {e}")
    verify_result = {'pass': False, 'error': str(e)}

try:
    with open(queue_file, 'r') as f:
        data = json.load(f)

    task_idx = next((i for i, t in enumerate(data.get('tasks', [])) if t['id'] == task_id), None)
    if task_idx is not None:
        task = data['tasks'][task_idx]

        # 更新 verify_result
        task['verify_result'] = verify_result

        # 添加 L2-3 执行记录（如果不存在）
        executions = task.get('executions', [])
        l23_exec = next((e for e in executions if e.get('type') == 'auto-verify'), None)

        if not l23_exec:
            l23_exec = {
                'id': 'l2-3-auto-verify',
                'name': 'L2-3 自动验证',
                'type': 'auto-verify',
                'executor': 'script',
                'state': 'completed',
                'started_at': None,
                'finished_at': None
            }
            executions.append(l23_exec)
            task['executions'] = executions

        l23_exec['state'] = 'completed' if verify_status == 'passed' else 'failed'
        l23_exec['finished_at'] = __import__('datetime').datetime.utcnow().isoformat() + 'Z'
        l23_exec['verify_result'] = verify_result

        with open(queue_file, 'w') as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

        print(f"[L2-3] Updated task-queue.json for {task_id}")
except Exception as e:
    print(f"Error updating task-queue.json: {e}")
PYEOF
else
    echo "[L2-3] Warning: No result file found at $RESULT_FILE"
fi

echo "=========================================="
echo "[L2-3] Auto-verify complete: $VERIFY_STATUS"

# 返回状态码
if [ "$VERIFY_STATUS" = "passed" ]; then
    exit 0
else
    exit 1
fi
