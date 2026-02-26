#!/bin/bash
# task-state.sh — 任务状态机
# 用法:
#   task-state.sh get <task_id>              → 输出当前状态
#   task-state.sh set <task_id> <state>      → 强制设置（仅内部用）
#   task-state.sh transition <task_id> <to>  → 合法转移（检查前置状态）
#   task-state.sh list                       → 列出所有任务状态
#   task-state.sh evidence <task_id> <file>  → 添加证据文件

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

QUEUE_FILE="/root/.openclaw/workspace/task-queue.json"

# 确保文件存在
if [ ! -f "$QUEUE_FILE" ]; then
    echo '{"version":1,"config":{"maxConcurrent":2,"retryLimit":1},"tasks":[]}' > "$QUEUE_FILE"
fi

# 所有合法状态
# PROPOSED|PENDING_APPROVAL|REGISTERED|EXECUTING|CODE_DONE|VERIFYING|VERIFIED|VERIFY_FAILED|PENDING_REVIEW|DEPLOYING|DEPLOYED|NOTIFIED|BLOCKED|FIXING

ACTION="$1"
TASK_ID="$2"

case "$ACTION" in
  get)
    if [ -z "$TASK_ID" ]; then
      echo "用法: task-state.sh get <task_id>" >&2
      exit 1
    fi
    python3 << PYEOF
import json,sys
with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)
task = next((t for t in d.get('tasks', []) if t['id'] == '$TASK_ID'), None)
if task:
    print(task.get('state', 'NOT_FOUND'))
else:
    print('NOT_FOUND')
PYEOF
    ;;

  set)
    STATE="$3"
    EVIDENCE="${4:-}"
    if [ -z "$TASK_ID" ] || [ -z "$STATE" ]; then
      echo "用法: task-state.sh set <task_id> <state> [evidence]" >&2
      exit 1
    fi
    python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)

task_idx = next((i for i, t in enumerate(d.get('tasks', [])) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f'❌ 任务不存在: $TASK_ID', file=__import__('sys').stderr)
    exit(1)

task = d['tasks'][task_idx]
old = task.get('state', '')

# Initialize transitions if not exists
if 'transitions' not in task:
    task['transitions'] = []

task['state'] = '$STATE'
task['transitions'].append({
    'from': old, 'to': '$STATE',
    'at': datetime.utcnow().isoformat() + 'Z',
    'evidence': '$EVIDENCE'
})

# Update timestamps
if '$STATE' == 'EXECUTING' and not task.get('started_at'):
    task['started_at'] = datetime.utcnow().isoformat() + 'Z'
if '$STATE' in ('NOTIFIED', 'DEPLOYED') and not task.get('finished_at'):
    task['finished_at'] = datetime.utcnow().isoformat() + 'Z'

with open('$QUEUE_FILE', 'w') as f:
    json.dump(d, f, indent=2, ensure_ascii=False)

print(f'✅ $TASK_ID: {old} → $STATE')
PYEOF
    ;;

  transition)
    TARGET="$3"
    EVIDENCE="${4:-}"
    if [ -z "$TASK_ID" ] || [ -z "$TARGET" ]; then
      echo "用法: task-state.sh transition <task_id> <to> [evidence]" >&2
      exit 1
    fi
    python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)

task_idx = next((i for i, t in enumerate(d.get('tasks', [])) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f'❌ 任务不存在: $TASK_ID', file=__import__('sys').stderr)
    exit(1)

task = d['tasks'][task_idx]
current = task.get('state', '')

# 合法状态转移表
# BLOCKED 可以从任何状态转入
# FIXING → CODE_DONE
# PENDING_REVIEW → VERIFIED / VERIFY_FAILED
# DEPLOYING → DEPLOYED
# needs_deploy=false 时 VERIFIED → NOTIFIED（跳过部署）
# PENDING_APPROVAL: PROPOSED → PENDING_APPROVAL → REGISTERED/PROPOSED

VALID = {
    'PENDING_APPROVAL': ['PROPOSED'],          # proposal 生成完成
    'REGISTERED': ['PENDING_APPROVAL', 'PROPOSED'],  # 搞钱大王确认 或 兼容旧流程
    'EXECUTING': ['REGISTERED', 'PROPOSED'],   # 允许直接从 PROPOSED 开始执行
    'CODE_DONE': ['EXECUTING'],
    'VERIFYING': ['CODE_DONE'],
    'VERIFIED': ['CODE_DONE', 'VERIFYING', 'PENDING_REVIEW'],
    'VERIFY_FAILED': ['CODE_DONE', 'VERIFYING'],
    'PENDING_REVIEW': ['VERIFIED'],
    'FIXING': ['VERIFY_FAILED', 'CODE_DONE'],
    'DEPLOYING': ['VERIFIED', 'PENDING_REVIEW'],
    'DEPLOYED': ['DEPLOYING', 'VERIFIED'],  # 允许跳过 DEPLOYING
    'NOTIFIED': ['DEPLOYED', 'VERIFIED'],   # needs_deploy=false 时跳过部署
    'BLOCKED': ['PROPOSED', 'PENDING_APPROVAL', 'REGISTERED', 'EXECUTING', 'CODE_DONE', 'VERIFYING',
                'VERIFIED', 'VERIFY_FAILED', 'PENDING_REVIEW', 'DEPLOYING', 'FIXING'],
    'PROPOSED': ['PENDING_APPROVAL'],        # 允许从 PENDING_APPROVAL 退回
}

target = '$TARGET'
allowed = VALID.get(target, [])

# 特殊检查: VERIFIED → NOTIFIED 需要 needs_deploy=false
if target == 'NOTIFIED' and current == 'VERIFIED':
    needs_deploy = task.get('needs_deploy', False)
    if needs_deploy:
        print(f'❌ 非法转移: {current} → {target}（needs_deploy=true，需要先 DEPLOYING）', file=__import__('sys').stderr)
        exit(1)
    allowed = ['VERIFIED']

if current not in allowed:
    print(f'❌ 非法转移: {current} → {target}（允许: {allowed}）', file=__import__('sys').stderr)
    exit(1)

# Initialize transitions if not exists
if 'transitions' not in task:
    task['transitions'] = []

task['state'] = target
task['transitions'].append({
    'from': current, 'to': target,
    'at': datetime.utcnow().isoformat() + 'Z',
    'evidence': '$EVIDENCE'
})

# Update timestamps
if target == 'EXECUTING' and not task.get('started_at'):
    task['started_at'] = datetime.utcnow().isoformat() + 'Z'
if target in ('NOTIFIED', 'DEPLOYED') and not task.get('finished_at'):
    task['finished_at'] = datetime.utcnow().isoformat() + 'Z'

# Clear blocked info if unblocking
if target != 'BLOCKED':
    task['blocked_by'] = None
    task['blocked_reason'] = None

# 特殊: PENDING_APPROVAL → PROPOSED 时不清理 blocked_reason（保留拒绝原因）
if target == 'PROPOSED' and current == 'PENDING_APPROVAL':
    pass  # 保持 blocked_reason

with open('$QUEUE_FILE', 'w') as f:
    json.dump(d, f, indent=2, ensure_ascii=False)

print(f'✅ $TASK_ID: {current} → {target}')
PYEOF
    ;;

  list)
    python3 << 'PYEOF'
import json
with open('/root/.openclaw/workspace/task-queue.json', 'r') as f:
    d = json.load(f)

tasks = sorted(d.get('tasks', []), key=lambda t: -t.get('priority', 0))
if not tasks:
    print('（无任务）')
else:
    print(f"{'STATE':<18} | {'ID':<28} | {'LAST UPDATE'}")
    print("-" * 72)
    for t in tasks:
        state = t.get('state', '?')
        tid = t['id'][:26]
        ts = t.get('transitions', [])
        last = ts[-1]['at'][:16] if ts else (t.get('created_at', '?')[:16] if t.get('created_at') else '?')
        print(f"  {state:<18} | {tid:<28} | {last}")
PYEOF
    ;;

  evidence)
    FILE="$3"
    if [ -z "$TASK_ID" ] || [ -z "$FILE" ]; then
      echo "用法: task-state.sh evidence <task_id> <file>" >&2
      exit 1
    fi
    python3 << PYEOF
import json
from datetime import datetime

with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)

task_idx = next((i for i, t in enumerate(d.get('tasks', [])) if t['id'] == '$TASK_ID'), None)
if task_idx is None:
    print(f'❌ 任务不存在: $TASK_ID', file=__import__('sys').stderr)
    exit(1)

task = d['tasks'][task_idx]
if 'evidence_files' not in task:
    task['evidence_files'] = []

task['evidence_files'].append({
    'file': '$FILE',
    'at': datetime.utcnow().isoformat() + 'Z'
})

with open('$QUEUE_FILE', 'w') as f:
    json.dump(d, f, indent=2, ensure_ascii=False)

print(f'✅ 证据已添加: $FILE')
PYEOF
    ;;

  *)
    echo "task-state.sh — 任务状态机"
    echo "用法:"
    echo "  get <task_id>                 查询状态"
    echo "  set <task_id> <state>         强制设置"
    echo "  transition <task_id> <to>     合法转移"
    echo "  list                          列出所有"
    echo "  evidence <task_id> <file>     添加证据"
    echo ""
    echo "状态流:"
    echo "  PROPOSED → PENDING_APPROVAL → REGISTERED → EXECUTING → CODE_DONE → VERIFYING → VERIFIED → PENDING_REVIEW → DEPLOYING → DEPLOYED → NOTIFIED"
    echo "  特殊状态: BLOCKED (可从任意状态转入), FIXING (修复中)"
    echo "  验收失败: VERIFY_FAILED → FIXING → CODE_DONE"
    echo "  跳过部署: needs_deploy=false 时 VERIFIED → NOTIFIED"
    echo "  拒绝退回: PENDING_APPROVAL → PROPOSED"
    ;;
esac
