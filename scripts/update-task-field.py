#!/usr/bin/env python3
"""
update-task-field.py — 更新 task-queue.json 中任务的字段
用法:
  python3 update-task-field.py --task-id xxx --field coco_prompt --value "内容"
  python3 update-task-field.py --task-id xxx --field coco_prompt --value-file /tmp/prompt.md
"""
import sys, json, argparse

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--task-id', required=True)
    parser.add_argument('--field', required=True)
    parser.add_argument('--value', default=None)
    parser.add_argument('--value-file', default=None)
    args = parser.parse_args()
    
    if args.value_file:
        with open(args.value_file) as f:
            value = f.read()
    elif args.value:
        value = args.value
    else:
        print("Error: need --value or --value-file")
        sys.exit(1)
    
    queue_file = '/root/.openclaw/workspace/task-queue.json'
    with open(queue_file) as f:
        data = json.load(f)
    
    found = False
    for t in data['tasks']:
        if t.get('id') == args.task_id:
            t[args.field] = value
            found = True
            print(f"✅ Updated {args.task_id}.{args.field} ({len(value)} chars)")
            break
    
    if not found:
        print(f"❌ Task {args.task_id} not found")
        sys.exit(1)
    
    with open(queue_file, 'w') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

if __name__ == '__main__':
    main()
