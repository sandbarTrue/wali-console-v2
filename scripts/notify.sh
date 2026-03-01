#!/bin/bash
# notify.sh — 发送飞书通知
# 用法: notify.sh <message> [--verify-result <path>] [--dm] [--approval <task_id>] [--final-review <task_id>]
#   --verify-result: 验收结果 JSON 文件路径，会附加验收摘要到消息末尾
#   --dm: 尝试发送私信给搞钱大王（需要用户先与机器人建立会话，否则 fallback 到 webhook）
#   --approval: 发送审批请求通知（包含 proposal 摘要和命令提示）
#   --final-review: 发送最终确认请求通知
#
# 注意：飞书私信要求用户先主动与机器人发过消息。
# 如果私信失败，会自动 fallback 到群 webhook。

export PATH=/root/.nvm/versions/node/v24.10.0/bin:/usr/local/bin:$PATH

MSG=""
VERIFY_RESULT_PATH=""
USE_DM=false
APPROVAL_TASK_ID=""
FINAL_REVIEW_TASK_ID=""
WORKSPACE="/root/.openclaw/workspace"
PROPOSALS_DIR="$WORKSPACE/proposals"
# 默认目标群（Kola管理后台）
TARGET_CHAT_ID="${NOTIFY_CHAT_ID:-oc_65c02a2595b09ed2cc8efc4871363e4c}"

# 周军的 Open ID（用于私信）
CEO_OPEN_ID="ou_a9c16b75a237982f33707428447e68ba"

# 飞书 App 凭证（从 OpenClaw 配置读取）
FEISHU_APP_ID="${FEISHU_APP_ID:-cli_a3107947517f500e}"
FEISHU_APP_SECRET="${FEISHU_APP_SECRET:-$(python3 -c "import json; print(json.load(open('/root/.openclaw/openclaw.json'))['channels']['feishu']['appSecret'])" 2>/dev/null)}"

# 解析参数（支持 --dm 在消息前面或后面）
while [ $# -gt 0 ]; do
    case "$1" in
        --verify-result)
            VERIFY_RESULT_PATH="$2"
            shift 2
            ;;
        --dm)
            USE_DM=true
            shift
            ;;
        --approval)
            APPROVAL_TASK_ID="$2"
            shift 2
            ;;
        --final-review)
            FINAL_REVIEW_TASK_ID="$2"
            shift 2
            ;;
        *)
            if [ -z "$MSG" ]; then
                MSG="$1"
            else
                MSG="$MSG $1"
            fi
            shift
            ;;
    esac
done

# 处理 --approval 通知
if [ -n "$APPROVAL_TASK_ID" ]; then
    MSG=$(python3 << PYEOF
import json
import os

task_id = "$APPROVAL_TASK_ID"
proposals_dir = "$PROPOSALS_DIR"
workspace = "$WORKSPACE"

# 读取任务信息
queue_file = f"{workspace}/task-queue.json"
try:
    with open(queue_file, 'r') as f:
        data = json.load(f)
    task = next((t for t in data.get('tasks', []) if t['id'] == task_id), None)
except:
    task = None

if not task:
    print(f"📋 新提案待确认: {task_id}")
    exit(0)

task_name = task.get('name', task_id)

# 读取 proposal 文件
proposal_path = f"{proposals_dir}/{task_id}.md"
intent = "(未找到)"
in_scope = "(未找到)"
verify_type = "未知"
check_count = 0

if os.path.exists(proposal_path):
    with open(proposal_path, 'r') as f:
        content = f.read()
    
    # 提取 Intent
    import re
    intent_match = re.search(r'##\s*Intent[^\n]*\n(.+?)(?=##|$)', content, re.DOTALL | re.IGNORECASE)
    if intent_match:
        intent = intent_match.group(1).strip()[:200]
    
    # 提取 In Scope
    scope_match = re.search(r'###\s*In Scope[^\n]*\n(.+?)(?=###|##|$)', content, re.DOTALL | re.IGNORECASE)
    if scope_match:
        in_scope = scope_match.group(1).strip()[:300]
    
    # 统计检查项
    check_count = len(re.findall(r'-\s*name:', content))
    if 'verify:' in content:
        verify_type = "script"
    elif 'type:\s*browser' in content:
        verify_type = "browser"
    elif 'type:\s*manual' in content:
        verify_type = "manual"

msg = f"""📋 新提案待确认: {task_name}

📌 目的: {intent}

📑 范围: {in_scope}

🔍 验收: {verify_type} 类型 ({check_count} 项检查)

👉 确认命令: curl -X POST http://127.0.0.1:3850/approve-proposal -H "Content-Type: application/json" -d '{{"task_id":"{task_id}"}}'
👉 拒绝命令: curl -X POST http://127.0.0.1:3850/reject-proposal -H "Content-Type: application/json" -d '{{"task_id":"{task_id}","reason":"修改意见"}}'
🔗 Task ID: {task_id}"""

print(msg)
PYEOF
)
    USE_DM=true
fi

# 处理 --final-review 通知
if [ -n "$FINAL_REVIEW_TASK_ID" ]; then
    MSG=$(python3 << PYEOF
import json
import os

task_id = "$FINAL_REVIEW_TASK_ID"
workspace = "$WORKSPACE"

# 读取任务信息
queue_file = f"{workspace}/task-queue.json"
try:
    with open(queue_file, 'r') as f:
        data = json.load(f)
    task = next((t for t in data.get('tasks', []) if t['id'] == task_id), None)
except:
    task = None

if not task:
    print(f"🎉 任务待最终确认: {task_id}")
    exit(0)

task_name = task.get('name', task_id)
verify_result = task.get('verify_result', {})

# 构建验收摘要
passed = 0
total = 0
if verify_result and 'checks' in verify_result:
    checks = verify_result['checks']
    passed = sum(1 for c in checks if c.get('pass', False))
    total = len(checks)

summary = f"{passed}/{total} 通过" if total > 0 else "无检查项"

msg = f"""🎉 任务待最终确认: {task_name}

📋 验收结果: {summary}
🔗 Task ID: {task_id}

👉 确认完成: curl -X POST http://127.0.0.1:3850/approve-final -H "Content-Type: application/json" -d '{{"task_id":"{task_id}"}}'
👉 返回修复: curl -X POST http://127.0.0.1:3850/reject -H "Content-Type: application/json" -d '{{"task_id":"{task_id}","reason":"需要修复"}}'
"""

print(msg)
PYEOF
)
    USE_DM=true
fi

if [ -z "$MSG" ]; then
    echo "Usage: notify.sh <message> [--verify-result <path>] [--dm] [--approval <task_id>] [--final-review <task_id>]"
    exit 1
fi

# 如果有验收结果，附加摘要
if [ -n "$VERIFY_RESULT_PATH" ] && [ -f "$VERIFY_RESULT_PATH" ]; then
    VERIFY_SUMMARY=$(python3 << PYEOF
import json
import sys

try:
    with open("$VERIFY_RESULT_PATH", "r") as f:
        result = json.load(f)
except Exception as e:
    print(f"\n📋 验收结果读取失败: {e}")
    sys.exit(0)

checks = result.get("checks", [])
passed = sum(1 for c in checks if c.get("passed", False))
total = len(checks)

if total == 0:
    print("\n📋 无验收检查项")
    sys.exit(0)

status = "✅" if passed == total else "❌"
summary = f"\n📋 验收结果: {passed}/{total} 通过 {status}"

for c in checks:
    mark = "✅" if c.get("passed", False) else "❌"
    name = c.get("name", "?")[:50]
    detail = ""
    if not c.get("passed", False):
        actual = c.get("actual", "")
        if actual:
            detail = f": {actual[:30]}"
    summary += f"\n  {mark} {name}{detail}"

print(summary)
PYEOF
)
    MSG="${MSG}${VERIFY_SUMMARY}"
fi

# 发送飞书私信（使用 Bot API）
send_feishu_dm() {
    local msg="$1"
    
    # 获取 tenant_access_token
    local TOKEN=$(curl -s -X POST "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" \
        -H "Content-Type: application/json" \
        -d "{\"app_id\":\"$FEISHU_APP_ID\",\"app_secret\":\"$FEISHU_APP_SECRET\"}" | \
        python3 -c "import json,sys; print(json.load(sys.stdin).get('tenant_access_token',''))" 2>/dev/null)
    
    if [ -z "$TOKEN" ]; then
        echo "Failed to get tenant_access_token, falling back to webhook"
        return 1
    fi
    
    # 构造完整的请求 JSON（用 python3 避免 shell 转义地狱）
    local RESULT=$(python3 -c "
import json, subprocess, sys
msg = '''$msg'''
body = {
    'receive_id': '$CEO_OPEN_ID',
    'msg_type': 'text',
    'content': json.dumps({'text': msg})
}
result = subprocess.run([
    'curl', '-s', '-X', 'POST',
    'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id',
    '-H', 'Authorization: Bearer $TOKEN',
    '-H', 'Content-Type: application/json',
    '-d', json.dumps(body)
], capture_output=True, text=True)
print(result.stdout)
" 2>/dev/null)
    
    local CODE=$(echo "$RESULT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('code',-1))" 2>/dev/null)
    
    if [ "$CODE" = "0" ]; then
        echo "DM sent to CEO successfully"
        return 0
    else
        echo "DM failed (code $CODE), falling back to webhook"
        return 1
    fi
}

# 发送飞书消息到群（通过 IM API）
send_to_group() {
    local msg="$1"

    local TOKEN=$(curl -s -X POST "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" \
        -H "Content-Type: application/json" \
        -d "{\"app_id\":\"$FEISHU_APP_ID\",\"app_secret\":\"$FEISHU_APP_SECRET\"}" | \
        python3 -c "import json,sys; print(json.load(sys.stdin).get('tenant_access_token',''))" 2>/dev/null)

    if [ -z "$TOKEN" ]; then
        echo "Failed to get tenant_access_token for group send"
        return 1
    fi

    local RESULT=$(python3 -c "
import json, subprocess, sys
msg = sys.stdin.read()
body = {
    'receive_id': '$TARGET_CHAT_ID',
    'msg_type': 'interactive',
    'content': json.dumps({
        'elements': [{'tag': 'div', 'text': {'content': msg, 'tag': 'lark_md'}}]
    })
}
result = subprocess.run([
    'curl', '-s', '-X', 'POST',
    'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id',
    '-H', 'Authorization: Bearer $TOKEN',
    '-H', 'Content-Type: application/json',
    '-d', json.dumps(body)
], capture_output=True, text=True)
print(result.stdout)
" <<< "$msg" 2>/dev/null)

    local CODE=$(echo "$RESULT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('code',-1))" 2>/dev/null)

    if [ "$CODE" = "0" ]; then
        echo "Group message sent to $TARGET_CHAT_ID"
        return 0
    else
        echo "Group send failed (code $CODE)"
        return 1
    fi
}

# 主逻辑：
# --dm → 私信周军，失败则 fallback 到群消息
# 默认 → 发到群（Kola管理后台群）
if [ "$USE_DM" = true ]; then
    if ! send_feishu_dm "$MSG"; then
        send_to_group "$MSG"
    fi
else
    send_to_group "$MSG"
fi

echo "Notified: ${MSG:0:50}..."
