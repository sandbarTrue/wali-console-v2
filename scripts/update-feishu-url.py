#!/usr/bin/env python3
"""回填飞书 URL 到 task-queue.json
用法: python3 scripts/update-feishu-url.py <task_id> <field> <url>
例: python3 scripts/update-feishu-url.py xxx proposal_feishu_url https://feishu.cn/docx/xxx
"""
import json, sys, fcntl

TASK_QUEUE = '/root/.openclaw/workspace/task-queue.json'

if len(sys.argv) < 4:
    print("Usage: python3 update-feishu-url.py <task_id> <field> <url>")
    sys.exit(1)

task_id, field, url = sys.argv[1], sys.argv[2], sys.argv[3]

with open(TASK_QUEUE, 'r+', encoding='utf-8') as f:
    fcntl.flock(f, fcntl.LOCK_EX)
    data = json.load(f)
    found = False
    for t in data.get('tasks', []):
        if t.get('id') == task_id:
            t[field] = url
            found = True
            break
    if not found:
        print(f"❌ task {task_id} not found")
        fcntl.flock(f, fcntl.LOCK_UN)
        sys.exit(1)
    f.seek(0)
    f.truncate()
    json.dump(data, f, ensure_ascii=False, indent=2)
    fcntl.flock(f, fcntl.LOCK_UN)
    print(f"✅ {task_id}.{field} = {url}")
