#!/usr/bin/env bash
# create-and-link.sh — 创建飞书文档并自动回写 URL 到 task-queue.json
# 用法: bash create-and-link.sh --task-id xxx --type proposal --title "标题" --file content.md

set -euo pipefail

TASK_ID="" TYPE="" TITLE="" FILE="" USER="ou_a9c16b75a237982f33707428447e68ba"

while [[ $# -gt 0 ]]; do
  case $1 in
    --task-id) TASK_ID="$2"; shift 2 ;;
    --type) TYPE="$2"; shift 2 ;;  # proposal|solution|testcase|verify
    --title) TITLE="$2"; shift 2 ;;
    --file) FILE="$2"; shift 2 ;;
    --user) USER="$2"; shift 2 ;;
    *) echo "Unknown: $1"; exit 1 ;;
  esac
done

[[ -z "$TASK_ID" || -z "$TYPE" || -z "$TITLE" || -z "$FILE" ]] && {
  echo "❌ Missing required args: --task-id, --type, --title, --file"
  exit 1
}

SKILL_DIR="/root/.openclaw/workspace/skills/lark-manager"

# 1. 创建飞书文档
echo "📝 Creating Feishu document..."
RESULT=$(node "$SKILL_DIR/scripts/lark_manager.js" create \
  --title "$TITLE" \
  --file "$FILE" \
  --user "$USER" 2>&1)

echo "$RESULT"

# 2. 提取 URL
URL=$(echo "$RESULT" | grep 'URL:' | awk '{print $2}')
[[ -z "$URL" ]] && { echo "❌ Failed to get URL"; exit 1; }

# 3. 回写到 task-queue.json
FIELD=""
case "$TYPE" in
  proposal) FIELD="proposal_feishu_url" ;;
  solution) FIELD="solution_feishu_url" ;;
  testcase) FIELD="testcase_feishu_url" ;;
  verify) FIELD="verify_feishu_url" ;;
  *) echo "❌ Invalid type: $TYPE"; exit 1 ;;
esac

python3 - "$TASK_ID" "$FIELD" "$URL" <<'PY'
import sys, json
task_id, field, url = sys.argv[1:4]
queue_file = '/root/.openclaw/workspace/task-queue.json'
with open(queue_file) as f:
    data = json.load(f)
found = False
for t in data['tasks']:
    if t.get('id') == task_id:
        t[field] = url
        found = True
        print(f'✅ {field} = {url}')
        break
if not found:
    print(f'⚠️ Task {task_id} not found in task-queue.json')
    sys.exit(1)
with open(queue_file, 'w') as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
PY

echo "✅ Document created and linked"
