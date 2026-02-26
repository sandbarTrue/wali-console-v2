#!/bin/bash
# approve-task.sh — 处理 proposal 确认
# 用法: 
#   approve-task.sh approve <task_id>     # 确认通过
#   approve-task.sh reject <task_id> [reason]  # 拒绝+原因
#   approve-task.sh status <task_id>      # 查看状态

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

ACTION="$1"
TASK_ID="$2"
REASON="${3:-}"
WORKSPACE="/root/.openclaw/workspace"
QUEUE_FILE="$WORKSPACE/task-queue.json"
PROPOSALS_DIR="$WORKSPACE/proposals"

if [ -z "$ACTION" ] || [ -z "$TASK_ID" ]; then
    echo "用法:"
    echo "  approve-task.sh approve <task_id>           # 确认通过"
    echo "  approve-task.sh reject <task_id> [reason]   # 拒绝+原因"
    echo "  approve-task.sh status <task_id>            # 查看状态"
    exit 1
fi

case "$ACTION" in
    status)
        # 查看任务状态
        python3 << PYEOF
import json

with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)

task = next((t for t in d.get('tasks', []) if t['id'] == '$TASK_ID'), None)
if not task:
    print('❌ 任务不存在: $TASK_ID')
    exit(1)

print(f"任务ID: {task['id']}")
print(f"名称: {task.get('name', 'N/A')}")
print(f"当前状态: {task.get('state', 'N/A')}")
print(f"类型: {task.get('type', 'N/A')}")
print(f"来源: {task.get('source', 'N/A')}")

proposal = task.get('proposal', '')
if proposal:
    print(f"Proposal: {proposal}")
    # 检查 proposal 文件是否存在
    import os
    full_path = f'$WORKSPACE/{proposal}' if not proposal.startswith('/') else proposal
    if os.path.exists(full_path):
        # 检查是否有 verify 块
        with open(full_path, 'r') as pf:
            content = pf.read()
            has_verify = 'verify:' in content
            print(f"Proposal 文件: ✅ 存在")
            print(f"Verify 块: {'✅ 有' if has_verify else '❌ 缺失'}")
    else:
        print(f"Proposal 文件: ❌ 不存在 ({full_path})")
else:
    print("Proposal: ❌ 未指定")

if task.get('blocked_reason'):
    print(f"拒绝原因: {task['blocked_reason']}")
PYEOF
        ;;

    approve)
        # 确认通过
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)

task_idx = next((i for i, t in enumerate(d.get('tasks', [])) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print('❌ 任务不存在: $TASK_ID')
    exit(1)

task = d['tasks'][task_idx]
current = task.get('state', '')

# 检查当前状态必须是 PENDING_APPROVAL
if current != 'PENDING_APPROVAL':
    print(f'❌ 任务状态必须是 PENDING_APPROVAL（当前: {current}）')
    print('提示: 如果任务在 PROPOSED 状态，请先生成 proposal')
    exit(1)

# 检查 proposal 文件存在
proposal = task.get('proposal', '')
if not proposal:
    print('❌ 任务未指定 proposal 文件')
    exit(1)

import os
full_path = f'$WORKSPACE/{proposal}' if not proposal.startswith('/') else proposal
if not os.path.exists(full_path):
    print(f'❌ Proposal 文件不存在: {full_path}')
    exit(1)

# 检查 verify 块
with open(full_path, 'r') as pf:
    content = pf.read()
    if 'verify:' not in content:
        print('❌ Proposal 缺少 verify 块，请先运行 generate-proposal.sh 补写')
        exit(1)

# 状态改为 REGISTERED
if 'transitions' not in task:
    task['transitions'] = []

task['state'] = 'REGISTERED'
task['transitions'].append({
    'from': current, 'to': 'REGISTERED',
    'at': datetime.utcnow().isoformat() + 'Z',
    'evidence': 'approved'
})

# 清除阻塞信息
task['blocked_by'] = None
task['blocked_reason'] = None

with open('$QUEUE_FILE', 'w') as f:
    json.dump(d, f, indent=2, ensure_ascii=False)

print(f'✅ $TASK_ID: {current} → REGISTERED')
print('✅ 已确认，可以开始执行')
PYEOF
        ;;

    reject)
        # 拒绝，退回修改
        python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)

task_idx = next((i for i, t in enumerate(d.get('tasks', [])) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print('❌ 任务不存在: $TASK_ID')
    exit(1)

task = d['tasks'][task_idx]
current = task.get('state', '')

# 检查当前状态必须是 PENDING_APPROVAL
if current != 'PENDING_APPROVAL':
    print(f'❌ 任务状态必须是 PENDING_APPROVAL（当前: {current}）')
    exit(1)

# 状态改回 PROPOSED
if 'transitions' not in task:
    task['transitions'] = []

task['state'] = 'PROPOSED'
task['transitions'].append({
    'from': current, 'to': 'PROPOSED',
    'at': datetime.utcnow().isoformat() + 'Z',
    'evidence': 'rejected'
})

# 记录拒绝原因
reason = '$REASON' if '$REASON' else '需要修改'
task['blocked_reason'] = reason

with open('$QUEUE_FILE', 'w') as f:
    json.dump(d, f, indent=2, ensure_ascii=False)

print(f'🔄 $TASK_ID: {current} → PROPOSED')
print(f'🔄 已退回修改: {reason}')
PYEOF
        ;;

    *)
        echo "❌ 未知操作: $ACTION" >&2
        echo "可用操作: approve, reject, status" >&2
        exit 1
        ;;
esac
