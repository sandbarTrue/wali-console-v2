#!/bin/bash
# verify-runner.sh — 自动化验证层 (verify-runner)
# 用法1: verify-runner.sh <plan-json-path> [--task-id <id>]
# 用法2: verify-runner.sh <task_id> (L2-3 自动验证模式)
#
# 模式1: 读取 plan.json 中的 checklist，执行 auto 类型检查，生成验证报告。
# 模式2: 封装 verify.sh 调用，将结果写入 task-queue.json 的执行记录。
# 被 scheduler.js 的 triggerAutoVerify() 调用。

set -euo pipefail

# 参数解析
PLAN_JSON=""
TASK_ID=""
MODE="task"  # plan 或 task

while [[ $# -gt 0 ]]; do
    case "$1" in
        --task-id)
            TASK_ID="$2"
            shift 2
            ;;
        --help)
            echo "用法1 (plan验证): verify-runner.sh <plan-json-path> [--task-id <id>]"
            echo "用法2 (L2-3验证): verify-runner.sh <task_id>"
            exit 0
            ;;
        *)
            if [[ -z "$PLAN_JSON" && "$1" == *.json ]]; then
                PLAN_JSON="$1"
                MODE="plan"
            elif [[ -z "$TASK_ID" && "$MODE" != "plan" ]]; then
                TASK_ID="$1"
            fi
            shift
            ;;
    esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE="/root/.openclaw/workspace"
REPORTS_DIR="$WORKSPACE/wali-console/reports"

# 创建 reports 目录
mkdir -p "$REPORTS_DIR"

if [[ "$MODE" == "plan" ]]; then
    # ==================== PLAN 验证模式 ====================
    if [[ ! -f "$PLAN_JSON" ]]; then
        echo "❌ 文件不存在: $PLAN_JSON"
        exit 1
    fi

    # 读取 plan.json
    PLAN_DATA=$(cat "$PLAN_JSON")
    PLAN_TASK_ID=$(echo "$PLAN_DATA" | python3 -c "import sys,json; print(json.load(sys.stdin).get('taskId', ''))")
    if [[ -z "$TASK_ID" ]]; then
        TASK_ID="$PLAN_TASK_ID"
    fi
    if [[ -z "$TASK_ID" ]]; then
        TASK_ID="plan-$(basename "$PLAN_JSON" .json)"
    fi

    echo "🔍 Plan验证开始: $PLAN_JSON (taskId: $TASK_ID)"
    echo "=========================================="

    # 解析 checklist
    CHECKLIST_JSON=$(echo "$PLAN_DATA" | python3 -c "
import sys, json
data = json.load(sys.stdin)
checklist = data.get('checklist', [])
print(json.dumps(checklist))
    ")

    TOTAL=0
    PASSED=0
    FAILED=0
    SKIPPED=0
    ITEMS=()

    # 使用 Python 处理检查项并生成报告
    python3 << PYEOF
import sys, json, os, subprocess, datetime

plan_data = json.loads('''$PLAN_DATA''')
checklist = plan_data.get('checklist', [])
task_id = '$TASK_ID'

total = len(checklist)
passed = 0
failed = 0
skipped = 0
items = []

for item in checklist:
    item_id = item.get('id', '')
    desc = item.get('description', '')
    item_type = item.get('type', '')
    cmd = item.get('verify_command', '')
    expected = item.get('expected', '')
    
    if item_type == 'auto':
        print(f"▶️ [{item_id}] {desc}")
        print(f"   命令: {cmd}")
        actual = ''
        status = 'fail'
        exit_code = 0
        try:
            # 执行命令
            result = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=30)
            stdout = result.stdout
            stderr = result.stderr
            exit_code = result.returncode
            actual = stdout
            if stderr:
                actual += '\n' + stderr
        except Exception as e:
            actual = str(e)
            exit_code = 1
        
        # 判断结果
        if expected == 'exit code 0':
            if exit_code == 0:
                status = 'pass'
                passed += 1
            else:
                failed += 1
        else:
            # 比较输出（预期可能包含 \n）
            expected_lines = expected.replace('\\n', '\n')
            if actual.rstrip('\n') == expected_lines.rstrip('\n'):
                status = 'pass'
                passed += 1
            else:
                failed += 1
        print(f"   状态: {status}")
        items.append({
            'id': item_id,
            'description': desc,
            'type': item_type,
            'verify_command': cmd,
            'expected': expected,
            'actual': actual,
            'status': status
        })
    elif item_type in ('screenshot', 'review'):
        print(f"⏭️ [{item_id}] {desc} (类型: {item_type}) -> SKIP")
        skipped += 1
        items.append({
            'id': item_id,
            'description': desc,
            'type': item_type,
            'verify_command': cmd,
            'expected': expected,
            'actual': '',
            'status': 'skip'
        })
    else:
        print(f"⚠️ [{item_id}] {desc} (未知类型: {item_type}) -> SKIP")
        skipped += 1
        items.append({
            'id': item_id,
            'description': desc,
            'type': item_type,
            'verify_command': cmd,
            'expected': expected,
            'actual': '',
            'status': 'skip'
        })

# 生成报告
timestamp = datetime.datetime.utcnow().isoformat() + 'Z'
report_file = '$REPORTS_DIR/task-{}-report.json'.format(task_id)
report = {
    'taskId': task_id,
    'timestamp': timestamp,
    'summary': {'total': total, 'passed': passed, 'failed': failed, 'skipped': skipped},
    'items': items
}
with open(report_file, 'w') as f:
    json.dump(report, f, indent=2, ensure_ascii=False)

print("==========================================")
print(f"📊 验证完成: {passed} 通过, {failed} 失败, {skipped} 跳过")
print(f"📁 报告: {report_file}")

# 设置退出码
sys.exit(0 if failed == 0 else 1)
PYEOF
    exit $?

else
    # ==================== TASK 验证模式 (L2-3) ====================
    if [ -z "$TASK_ID" ]; then
        echo "用法1 (plan验证): verify-runner.sh <plan-json-path> [--task-id <id>]"
        echo "用法2 (L2-3验证): verify-runner.sh <task_id>"
        exit 1
    fi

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
fi
