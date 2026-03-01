#!/bin/bash
# task-queue.sh — 任务队列操作 (v2 数据结构)
# 用法:
#   task-queue.sh list                    # 列出所有任务（按优先级）
#   task-queue.sh add <json>              # 添加任务
#   task-queue.sh get <task_id>           # 获取任务详情
#   task-queue.sh show <task_id>          # 展示任务详情（含 executions）
#   task-queue.sh update <task_id> <json> # 更新任务字段
#   task-queue.sh reorder <task_id> <priority> # 改优先级
#   task-queue.sh block <task_id> <reason>     # 标记卡住
#   task-queue.sh unblock <task_id>            # 解除卡住
#   task-queue.sh reset [--dry-run]            # 搬迁重置（清空所有状态为 PROPOSED）
#   task-queue.sh next-l1                      # 返回下一个可执行的 L1 任务
#   task-queue.sh next-l2 <task_id>            # 返回下一个可执行的 L2 execution
#   task-queue.sh exec-done <task_id> <exec_id> [pass|fail] # 标记 execution 完成
#   task-queue.sh add-execution <task_id> <name> <executor> <model> # 添加新的 execution

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

QUEUE_FILE="/root/.openclaw/workspace/task-queue.json"

# 确保文件存在
if [ ! -f "$QUEUE_FILE" ]; then
    echo '{"version":2,"config":{"maxConcurrent":2,"maxConcurrentCC":5,"maxAgentConcurrent":5,"maxRetries":3,"autoThrottle":true,"retryLimit":1,"blockTimeoutMs":7200000,"reviewTimeoutMs":86400000},"tasks":[]}' > "$QUEUE_FILE"
fi

ACTION="$1"

show_usage() {
    echo "task-queue.sh — 任务队列操作 (v2)"
    echo ""
    echo "用法:"
    echo "  list                          列出所有任务（按优先级排序）"
    echo "  add '<json>'                  添加任务（JSON 字符串）"
    echo "  get <task_id>                 获取任务详情（JSON）"
    echo "  show <task_id>                展示任务详情（含 executions 列表）"
    echo "  update <task_id> '<json>'     更新任务字段（JSON 字符串）"
    echo "  reorder <task_id> <priority>  修改优先级"
    echo "  block <task_id> <reason>      标记任务卡住"
    echo "  unblock <task_id>             解除卡住"
    echo "  reset [--dry-run]             搬迁重置（所有任务状态改为 PROPOSED）"
    echo "  next-l1                       返回下一个可执行的 L1 任务 ID"
    echo "  next-l2 <task_id>             返回指定任务下一个可执行的 L2 execution ID"
    echo "  exec-done <task_id> <exec_id> [pass|fail]  标记 execution 完成"
    echo "  add-execution <task_id> <name> <executor> <model>  添加新的 execution"
    echo ""
    echo "状态: PROPOSED|REGISTERED|EXECUTING|CODE_DONE|VERIFYING|VERIFIED|VERIFY_FAILED|PENDING_REVIEW|DEPLOYING|DEPLOYED|NOTIFIED|BLOCKED|FIXING"
}

case "$ACTION" in
    list)
        python3 << 'PYEOF'
import json

with open('/root/.openclaw/workspace/task-queue.json', 'r') as f:
    data = json.load(f)

def parse_priority(p):
    """将各种格式的优先级统一转成数字: P0→0, P80→80, '80'→80, 0→0"""
    if p is None:
        return 50
    s = str(p).strip().upper()
    if s.startswith('P'):
        s = s[1:]
    try:
        return int(s)
    except ValueError:
        return 50

tasks = sorted(data['tasks'], key=lambda t: -parse_priority(t.get('priority')))

print(f"{'ID':<30} {'P':<4} {'STATE':<15} {'EXEC':<5} {'NAME'}")
print("-" * 110)
for t in tasks:
    tid = t['id'][:28]
    p = t.get('priority', '?')
    state = t.get('state', '?')
    exec_count = len(t.get('executions', []))
    name = t.get('name', '?')[:50]
    print(f"{tid:<30} {p:<4} {state:<15} {exec_count:<5} {name}")
PYEOF
        ;;

    add)
        JSON="$2"
        if [ -z "$JSON" ]; then
            echo "用法: task-queue.sh add '<json>'" >&2
            exit 1
        fi
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

new_task = json.loads('''$JSON''')

# 确保必要字段
if 'id' not in new_task:
    print("❌ 缺少 id 字段", file=__import__('sys').stderr)
    exit(1)
if 'state' not in new_task:
    new_task['state'] = 'PROPOSED'
if 'created_at' not in new_task:
    new_task['created_at'] = datetime.utcnow().isoformat() + 'Z'
if 'executions' not in new_task:
    new_task['executions'] = []
if 'verify_report' not in new_task:
    new_task['verify_report'] = None

# 检查重复 ID
if any(t['id'] == new_task['id'] for t in data['tasks']):
    print(f"❌ 任务 ID 已存在: {new_task['id']}", file=__import__('sys').stderr)
    exit(1)

data['tasks'].append(new_task)

with open('$QUEUE_FILE', 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f"✅ 添加任务: {new_task['id']}")
PYEOF
        ;;

    get)
        TASK_ID="$2"
        if [ -z "$TASK_ID" ]; then
            echo "用法: task-queue.sh get <task_id>" >&2
            exit 1
        fi
        python3 << PYEOF
import json

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task = next((t for t in data['tasks'] if t['id'] == '$TASK_ID'), None)
if not task:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

print(json.dumps(task, indent=2, ensure_ascii=False))
PYEOF
        ;;

    show)
        TASK_ID="$2"
        if [ -z "$TASK_ID" ]; then
            echo "用法: task-queue.sh show <task_id>" >&2
            exit 1
        fi
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task = next((t for t in data['tasks'] if t['id'] == '$TASK_ID'), None)
if not task:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

# 展示任务基本信息
print(f"📋 任务: {task.get('name', '?')}")
print(f"   ID: {task['id']}")
print(f"   状态: {task.get('state', '?')}")
print(f"   优先级: {task.get('priority', 0)}")
print(f"   类型: {task.get('type', '?')}")
print(f"   来源: {task.get('source', '?')}")

# 展示 executions 列表
executions = task.get('executions', [])
print(f"\n📊 执行记录 ({len(executions)} 个):")
if executions:
    print(f"{'ID':<20} {'EXECUTOR':<15} {'MODEL':<10} {'STATE':<12} {'NAME'}")
    print("-" * 90)
    for e in sorted(executions, key=lambda x: x.get('order', 0)):
        eid = e.get('id', '?')[:18]
        executor = (e.get('executor') or '?')[:13]
        model = (e.get('model') or '-')[:8]
        state = e.get('state', '?')[:10]
        name = (e.get('name') or '?')[:40]
        
        # 计算耗时
        started = e.get('started_at')
        finished = e.get('finished_at')
        duration = ""
        if started and finished:
            try:
                s = datetime.fromisoformat(started.replace('Z', '+00:00'))
                f = datetime.fromisoformat(finished.replace('Z', '+00:00'))
                delta = f - s
                if delta.total_seconds() < 60:
                    duration = f"{int(delta.total_seconds())}s"
                elif delta.total_seconds() < 3600:
                    duration = f"{int(delta.total_seconds() / 60)}m"
                else:
                    duration = f"{int(delta.total_seconds() / 3600)}h"
            except:
                pass
        
        print(f"{eid:<20} {executor:<15} {model:<10} {state:<12} {name} {duration}")
else:
    print("  无执行记录")

# 展示 steps 摘要
for e in executions:
    steps = e.get('steps', [])
    if steps:
        done = sum(1 for s in steps if s.get('state') == 'done')
        print(f"\n   {e.get('id', '?')} steps: {done}/{len(steps)} 完成")
        for s in steps[:5]:  # 只显示前5个
            status = "✅" if s.get('state') == 'done' else "⏳"
            print(f"     {status} {s.get('name', '?')}")
        if len(steps) > 5:
            print(f"     ... 还有 {len(steps) - 5} 个步骤")
PYEOF
        ;;

    update)
        TASK_ID="$2"
        JSON="$3"
        if [ -z "$TASK_ID" ] || [ -z "$JSON" ]; then
            echo "用法: task-queue.sh update <task_id> '<json>'" >&2
            exit 1
        fi
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task_idx = next((i for i, t in enumerate(data['tasks']) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

updates = json.loads('''$JSON''')
data['tasks'][task_idx].update(updates)

with open('$QUEUE_FILE', 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f"✅ 更新任务: $TASK_ID")
PYEOF
        ;;

    reorder)
        TASK_ID="$2"
        PRIORITY="$3"
        if [ -z "$TASK_ID" ] || [ -z "$PRIORITY" ]; then
            echo "用法: task-queue.sh reorder <task_id> <priority>" >&2
            exit 1
        fi
        python3 << PYEOF
import json

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task_idx = next((i for i, t in enumerate(data['tasks']) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

old = data['tasks'][task_idx].get('priority', 0)
data['tasks'][task_idx]['priority'] = $PRIORITY

with open('$QUEUE_FILE', 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f"✅ {TASK_ID}: priority {old} → {$PRIORITY}")
PYEOF
        ;;

    block)
        TASK_ID="$2"
        REASON="${3:-manual}"
        if [ -z "$TASK_ID" ]; then
            echo "用法: task-queue.sh block <task_id> <reason>" >&2
            exit 1
        fi
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task_idx = next((i for i, t in enumerate(data['tasks']) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

old = data['tasks'][task_idx].get('state', '?')
data['tasks'][task_idx]['state'] = 'BLOCKED'
data['tasks'][task_idx]['blocked_reason'] = '''$REASON'''

with open('$QUEUE_FILE', 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f"✅ {TASK_ID}: {old} → BLOCKED (reason: $REASON)")
PYEOF
        ;;

    unblock)
        TASK_ID="$2"
        if [ -z "$TASK_ID" ]; then
            echo "用法: task-queue.sh unblock <task_id>" >&2
            exit 1
        fi
        python3 << PYEOF
import json

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task_idx = next((i for i, t in enumerate(data['tasks']) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

task = data['tasks'][task_idx]
if task.get('state') != 'BLOCKED':
    print(f"❌ 任务未被阻塞: {task.get('state')}", file=__import__('sys').stderr)
    exit(1)

task['state'] = 'PROPOSED'
task['blocked_reason'] = None

with open('$QUEUE_FILE', 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f"✅ {TASK_ID}: BLOCKED → PROPOSED")
PYEOF
        ;;

    reset)
        DRY_RUN="false"
        if [ "$2" = "--dry-run" ]; then
            DRY_RUN="true"
        fi
        python3 << PYEOF
import json

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

count = 0
reset_tasks = []
for task in data['tasks']:
    # 不重置 NOTIFIED 状态（已完成的任务）
    if task.get('state') not in ('PROPOSED', 'NOTIFIED'):
        count += 1
        reset_tasks.append(task['id'])
        if not '''$DRY_RUN''':
            task['state'] = 'PROPOSED'
            task['started_at'] = None
            task['finished_at'] = None
            task['blocked_by'] = None
            task['blocked_reason'] = None
            # Reset executions too
            for execution in task.get('executions', []):
                execution['state'] = 'pending'
                execution['started_at'] = None
                execution['finished_at'] = None

if '''$DRY_RUN''':
    print(f"reset: {count} tasks would be reset")
    for tid in reset_tasks[:5]:
        print(f"  - {tid}")
    if len(reset_tasks) > 5:
        print(f"  ... and {len(reset_tasks) - 5} more")
else:
    with open('$QUEUE_FILE', 'w') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    print(f"reset: {count} tasks reset to PROPOSED")
PYEOF
        ;;

    next-l1)
        python3 << 'PYEOF'
import json
from datetime import datetime

with open('/root/.openclaw/workspace/task-queue.json', 'r') as f:
    data = json.load(f)

# 找出可执行的任务:
# 1. state 是 PROPOSED 或 EXECUTING
# 2. 不被其他任务阻塞 (depends_on 都完成或不为 BLOCKED)
# 3. 自己不是 BLOCKED
executable = []
completed_states = {'NOTIFIED', 'DEPLOYED'}

for task in data['tasks']:
    if task.get('state') == 'BLOCKED':
        continue
    # Check dependencies
    deps = task.get('depends_on', [])
    deps_ok = all(
        any(t['id'] == d and t.get('state') in completed_states for t in data['tasks'])
        for d in deps
    )
    if not deps_ok:
        continue
    if task.get('state') in ('PROPOSED', 'REGISTERED'):
        executable.append(task)
    elif task.get('state') == 'EXECUTING':
        # Check if there are pending executions
        has_pending = any(e.get('state') in ('pending', 'running') for e in task.get('executions', []))
        if has_pending:
            executable.append(task)

# Sort by priority desc
executable.sort(key=lambda t: -t.get('priority', 0))

if executable:
    print(executable[0]['id'])
else:
    print("")  # No executable task
PYEOF
        ;;

    next-l2)
        TASK_ID="$2"
        if [ -z "$TASK_ID" ]; then
            echo "用法: task-queue.sh next-l2 <task_id>" >&2
            exit 1
        fi
        python3 << PYEOF
import json

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task = next((t for t in data['tasks'] if t['id'] == '$TASK_ID'), None)
if not task:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

# Build a set of completed execution ids
completed_execs = set()
for e in task.get('executions', []):
    if e.get('state') == 'completed':
        completed_execs.add(e['id'])

# Find first pending execution whose dependencies are met
for e in sorted(task.get('executions', []), key=lambda x: x.get('order', 0)):
    if e.get('state') == 'pending':
        deps = e.get('depends_on', [])
        if all(d in completed_execs for d in deps):
            print(e['id'])
            exit(0)

print("")  # No executable execution
PYEOF
        ;;

    exec-done)
        TASK_ID="$2"
        EXEC_ID="$3"
        RESULT="${4:-pass}"
        if [ -z "$TASK_ID" ] || [ -z "$EXEC_ID" ]; then
            echo "用法: task-queue.sh exec-done <task_id> <exec_id> [pass|fail]" >&2
            exit 1
        fi
        python3 -c "
import json
from datetime import datetime
import sys

queue_file = '$QUEUE_FILE'
task_id = '$TASK_ID'
exec_id = '$EXEC_ID'
result = '$RESULT'

with open(queue_file, 'r') as f:
    data = json.load(f)

task_idx = next((i for i, t in enumerate(data.get('tasks', [])) if t['id'] == task_id), None)
if task_idx is None:
    print(f'❌ 任务不存在: {task_id}', file=sys.stderr)
    sys.exit(1)

task = data['tasks'][task_idx]
exec_idx = next((i for i, e in enumerate(task.get('executions', [])) if e['id'] == exec_id), None)
if exec_idx is None:
    print(f'❌ Execution 不存在: {exec_id}', file=sys.stderr)
    sys.exit(1)

execution = task['executions'][exec_idx]
old_state = execution.get('state', '?')
new_state = 'completed' if result == 'pass' else 'failed'
execution['state'] = new_state
execution['finished_at'] = datetime.utcnow().isoformat() + 'Z'

with open(queue_file, 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f'✅ {task_id}/{exec_id}: {old_state} → {new_state}')
"
        ;;

    add-execution)
        TASK_ID="$2"
        NAME="$3"
        EXECUTOR="${4:-claude-code}"
        MODEL="${5:-glm-5}"
        if [ -z "$TASK_ID" ] || [ -z "$NAME" ]; then
            echo "用法: task-queue.sh add-execution <task_id> <name> [executor] [model]" >&2
            exit 1
        fi
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    data = json.load(f)

task_idx = next((i for i, t in enumerate(data['tasks']) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f"❌ 任务不存在: $TASK_ID", file=__import__('sys').stderr)
    exit(1)

task = data['tasks'][task_idx]

# 生成新 execution ID
existing_ids = [e['id'] for e in task.get('executions', [])]
order = len(task.get('executions', [])) + 1
exec_id = f"exec-{order}"
while exec_id in existing_ids:
    order += 1
    exec_id = f"exec-{order}"

new_execution = {
    "id": exec_id,
    "name": '''$NAME''',
    "order": order,
    "executor": '''$EXECUTOR''',
    "model": '''$MODEL''',
    "state": "pending",
    "screen": None,
    "depends_on": [],
    "started_at": None,
    "finished_at": None,
    "retry_of": None,
    "retry_count": 0,
    "session_key": None,
    "cost_usd": None,
    "turns": None,
    "exit_code": None,
    "error": None,
    "verify": None,
    "verify_result": None,
    "steps": []
}

if 'executions' not in task:
    task['executions'] = []
task['executions'].append(new_execution)

with open('$QUEUE_FILE', 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)

print(f"✅ 添加 execution: {exec_id} ({'''$NAME'''})")
PYEOF
        ;;

    -h|--help|help|"")
        show_usage
        ;;

    *)
        echo "❌ 未知命令: $ACTION" >&2
        echo ""
        show_usage
        exit 1
        ;;
esac
