#!/bin/bash
# 用法: update-task.sh <task_id> <done|failed>
# 精确匹配 TASK.md 中的子任务并标记完成

TASK_ID="$1"
STATUS="$2"
TASK_FILE="/root/.openclaw/workspace/TASK.md"

if [ -z "$TASK_ID" ] || [ ! -f "$TASK_FILE" ]; then
  echo "Usage: update-task.sh <task_id> <done|failed>"
  exit 1
fi

# 找到 task_id 对应的 section，把该 section 下所有 [ ] 改为 [x]
# 方法：找到 "- id: $TASK_ID" 行，从它往上找到 ## 标题，把标题到下一个 ## 之间的 [ ] 改为 [x]
python3 << PYEOF
import re

TASK_ID = """$TASK_ID"""
TASK_FILE = """$TASK_FILE"""

with open(TASK_FILE, 'r') as f:
    content = f.read()

lines = content.split('\n')
in_section = False
task_section_start = -1
task_section_end = len(lines)

for i, line in enumerate(lines):
    if '- id: ' + TASK_ID in line or line.strip() == '- id: ' + TASK_ID:
        in_section = True
        # 回溯找到 ## 标题
        for j in range(i, -1, -1):
            if lines[j].startswith('## '):
                task_section_start = j
                break
        continue
    if in_section and line.startswith('## ') and i > task_section_start + 1:
        task_section_end = i
        break

if task_section_start >= 0:
    for i in range(task_section_start, task_section_end):
        lines[i] = lines[i].replace('- [ ]', '- [x]')
    # 把 [活跃] 改为 [完成]，[待办] 也改为 [完成]
    lines[task_section_start] = lines[task_section_start].replace('[活跃]', '[完成]')
    lines[task_section_start] = lines[task_section_start].replace('[待办]', '[完成]')
    
    with open(TASK_FILE, 'w') as f:
        f.write('\n'.join(lines))
    print(f"Updated task '{TASK_ID}' in TASK.md")
else:
    print(f"Task '{TASK_ID}' not found in TASK.md")
PYEOF

# === 同步更新 task-queue.json ===
QUEUE_FILE="/root/.openclaw/workspace/task-queue.json"
if [ -f "$QUEUE_FILE" ]; then
  python3 << PYEOF2
import json
task_id = "$TASK_ID"
status = "$STATUS"
state_map = {"done": "COMPLETED", "failed": "FAILED"}
new_state = state_map.get(status, status.upper())

with open("$QUEUE_FILE", "r") as f:
    data = json.load(f)

for task in data["tasks"]:
    if task["id"] == task_id:
        task["state"] = new_state
        break

with open("$QUEUE_FILE", "w") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)

print(f"Updated {task_id} to {new_state} in task-queue.json")
PYEOF2
fi
