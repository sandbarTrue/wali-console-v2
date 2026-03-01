#!/bin/bash
# ⚠️ DEPRECATED: 通知已统一走 event-daemon IM API，此脚本不再使用
# task-complete-notify.sh - 任务完成通知闭环（三层防线）
#
# 用法: task-complete-notify.sh <session> <status> <project> <type>
# 示例: task-complete-notify.sh direct-123 success /path/to/project run-direct
#
# 三层防线：
#   1. 飞书 Webhook 通知（实时推送，0 API 消耗）
#   2. TASK.md 自动更新（状态从 [ ] → [x]，或标记失败）
#   3. OpenClaw wake + task-done 文件（heartbeat 兜底巡检）
#
# 不用 set -e！每步独立执行，任何一步失败不影响其他步骤

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

SESSION="${1:-unknown}"
STATUS="${2:-unknown}"
PROJECT="${3:-unknown}"
TYPE="${4:-unknown}"
TIMESTAMP=$(date -Iseconds)
PROJECT_NAME=$(basename "$PROJECT")

echo "=========================================="
echo "[notify] $(date '+%Y-%m-%d %H:%M:%S')"
echo "[notify] Task completed: session=$SESSION status=$STATUS type=$TYPE project=$PROJECT_NAME"
echo "=========================================="

# ============================================================
# 防线 0: Conductor Skills 使用检查
# ============================================================
LOG_FILE="/tmp/openspec-bg-logs/${SESSION}.log"
CONDUCTOR_USED="unknown"
if [ -f "$LOG_FILE" ]; then
    if bash /root/.openclaw/workspace/scripts/check-conductor-usage.sh "$LOG_FILE" > /tmp/conductor-check-${SESSION}.txt 2>&1; then
        CONDUCTOR_USED="yes"
    else
        CONDUCTOR_USED="no"
    fi
    echo "[防线0] Conductor 使用检查: $CONDUCTOR_USED"
fi

# ============================================================
# 防线 1: 飞书 Webhook 通知（实时推送）
# ============================================================
# 私信通知搞钱大王（不走 PainRadar 群 webhook）
CEO_OPEN_ID="ou_527bdc608e85214fb4849d3d2613bb55"

# 从日志中提取任务标题（更有意义的通知内容）
TASK_TITLE=""
PROMPT_FILE="/tmp/openspec-bg-logs/${SESSION}-prompt.txt"
if [ -f "$PROMPT_FILE" ]; then
    # 尝试从 prompt 文件提取标题
    TASK_TITLE=$(head -5 "$PROMPT_FILE" | grep -m1 "^#" | sed 's/^#\s*//' | head -c 80)
fi
if [ -z "$TASK_TITLE" ]; then
    TASK_TITLE="$TYPE ($PROJECT_NAME)"
fi

# 从日志提取执行摘要
LOG_FILE="/tmp/openspec-bg-logs/${SESSION}.log"
SUMMARY=""
if [ -f "$LOG_FILE" ]; then
    # 提取 result 中的 num_turns 和 duration
    TURNS=$(grep -o '"num_turns":[0-9]*' "$LOG_FILE" | tail -1 | grep -o '[0-9]*')
    DURATION_MS=$(grep -o '"duration_ms":[0-9]*' "$LOG_FILE" | tail -1 | grep -o '[0-9]*')
    COST=$(grep -o '"total_cost_usd":[0-9.]*' "$LOG_FILE" | tail -1 | grep -o '[0-9.]*')
    if [ -n "$TURNS" ]; then
        DURATION_MIN=""
        if [ -n "$DURATION_MS" ] && [ "$DURATION_MS" -gt 0 ] 2>/dev/null; then
            DURATION_SEC=$((DURATION_MS / 1000))
            DURATION_MIN="${DURATION_SEC}s"
            if [ "$DURATION_SEC" -gt 60 ]; then
                DURATION_MIN="$((DURATION_SEC / 60))m$((DURATION_SEC % 60))s"
            fi
        fi
        SUMMARY="🔄 ${TURNS}轮交互"
        [ -n "$DURATION_MIN" ] && SUMMARY="$SUMMARY ⏱$DURATION_MIN"
        [ -n "$COST" ] && SUMMARY="$SUMMARY 💰\$${COST}"
    fi
fi

CONDUCTOR_TAG=""
if [ "$CONDUCTOR_USED" = "yes" ]; then
    CONDUCTOR_TAG="🎯 Conductor: ✅ 已使用"
elif [ "$CONDUCTOR_USED" = "no" ]; then
    CONDUCTOR_TAG="⚠️ Conductor: ❌ 未使用！"
fi

if [ "$STATUS" = "success" ]; then
    MSG="✅ 任务完成\n📋 $TASK_TITLE\n📁 $PROJECT_NAME\n$SUMMARY\n${CONDUCTOR_TAG}\n🕐 $(date '+%H:%M')"
else
    MSG="❌ 任务失败\n📋 $TASK_TITLE\n📁 $PROJECT_NAME\n$SUMMARY\n${CONDUCTOR_TAG}\n🕐 $(date '+%H:%M')\n📎 日志: ${SESSION}.log"
fi

echo "[防线1] 发送飞书私信..."
# 获取 tenant_access_token
APP_ID=$(node -e "const c=require('/root/.openclaw/openclaw.json'); console.log(c.channels?.feishu?.appId || '')")
APP_SECRET=$(node -e "const c=require('/root/.openclaw/openclaw.json'); console.log(c.channels?.feishu?.appSecret || '')")
TENANT_TOKEN=$(curl -s -X POST 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal' \
  -H 'Content-Type: application/json' \
  -d "{\"app_id\":\"$APP_ID\",\"app_secret\":\"$APP_SECRET\"}" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).tenant_access_token))")

# 发送私信
DM_RESULT=$(curl -s -w "\n%{http_code}" -X POST "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id" \
    -H "Authorization: Bearer $TENANT_TOKEN" \
    -H "Content-Type: application/json" \
    -d "{\"receive_id\":\"$CEO_OPEN_ID\",\"msg_type\":\"text\",\"content\":\"{\\\"text\\\":\\\"$MSG\\\"}\"}" 2>&1)
DM_HTTP=$(echo "$DM_RESULT" | tail -1)
echo "[防线1] DM HTTP=$DM_HTTP"

# ============================================================
# 防线 2: TASK.md 自动更新
# ============================================================
TASK_MD="/root/.openclaw/workspace/TASK.md"
echo "[防线2] 更新 TASK.md..."

if [ -f "$TASK_MD" ]; then
    # 方法：用 session ID 在 TASK.md 中匹配对应的子任务行，把 [ ] 改成 [x]
    # 例如: "- [ ] ⑥ OpenSpec 工作流显性化 | 工具: Claude Code + GLM-5 执行中 | session: direct-1771431067"
    if grep -q "$SESSION" "$TASK_MD"; then
        if [ "$STATUS" = "success" ]; then
            # 把包含 session ID 的 [ ] 行改为 [x]
            sed -i "/$SESSION/s/\[ \]/[x]/" "$TASK_MD"
            # 去掉 "执行中" 标记
            sed -i "/$SESSION/s/执行中/完成/" "$TASK_MD"
            echo "[防线2] TASK.md 已更新: session $SESSION 标记为完成"
        else
            # 失败：在行末追加失败标记
            sed -i "/$SESSION/s/$/ ❌ FAILED/" "$TASK_MD"
            echo "[防线2] TASK.md 已更新: session $SESSION 标记为失败"
        fi
    else
        echo "[防线2] TASK.md 中未找到 session $SESSION，尝试按项目名匹配..."
        # 备选：尝试匹配项目名 + "执行中" 的行
        if grep -q "执行中.*$PROJECT_NAME\|$PROJECT_NAME.*执行中" "$TASK_MD" 2>/dev/null; then
            if [ "$STATUS" = "success" ]; then
                sed -i "/执行中.*$PROJECT_NAME\|$PROJECT_NAME.*执行中/{s/\[ \]/[x]/; s/执行中/完成/;}" "$TASK_MD"
                echo "[防线2] TASK.md 按项目名 $PROJECT_NAME 匹配更新"
            fi
        else
            echo "[防线2] TASK.md 中也未找到项目名匹配，跳过"
        fi
    fi
    
    # 检查当前任务组是否所有子任务都完成了，如果是则把任务组标记为完成
    # 逻辑：找到包含 session 的最近一个 ## [活跃] 标题，检查其下所有 checkbox
    python3 - "$TASK_MD" <<'PYEOF'
import sys, re

task_md = sys.argv[1]
with open(task_md, 'r') as f:
    content = f.read()

lines = content.split('\n')
i = 0
changed = False
while i < len(lines):
    # 找到 ## [活跃] 开头的行
    m = re.match(r'^## \[活跃\] (.+)', lines[i])
    if m:
        task_start = i
        task_name = m.group(1)
        # 扫描这个任务下的所有 checkbox
        j = i + 1
        has_unchecked = False
        has_checked = False
        while j < len(lines) and not lines[j].startswith('## '):
            if re.match(r'^- \[ \]', lines[j].strip()):
                has_unchecked = True
            if re.match(r'^- \[x\]', lines[j].strip(), re.IGNORECASE):
                has_checked = True
            j += 1
        # 如果有 checkbox 且全部完成
        if has_checked and not has_unchecked:
            lines[task_start] = lines[task_start].replace('[活跃]', '[完成]')
            print(f'[防线2] 任务组 "{task_name}" 所有子任务完成，自动标记为 [完成]')
            changed = True
        i = j
    else:
        i += 1

if changed:
    with open(task_md, 'w') as f:
        f.write('\n'.join(lines))
PYEOF
else
    echo "[防线2] TASK.md 不存在，跳过"
fi

# ============================================================
# 防线 3: 看板数据更新 + OpenClaw wake + task-done 文件
# ============================================================
echo "[防线3] 更新看板数据..."
cd /root/.openclaw/workspace/collectors && node index.js > /tmp/notify-collector.log 2>&1 || true
echo "[防线3] Collector 完成"

# 写 task-done 文件（heartbeat 兜底检查用）
DONE_FILE="/tmp/task-done-${SESSION}.json"
echo "{\"session\":\"${SESSION}\",\"status\":\"${STATUS}\",\"exit_code\":0,\"timestamp\":\"${TIMESTAMP}\",\"project\":\"${PROJECT}\",\"type\":\"${TYPE}\",\"task_title\":\"${TASK_TITLE}\"}" > "$DONE_FILE"
echo "[防线3] task-done 文件已写入: $DONE_FILE"

# 触发 OpenClaw hooks/wake（立即唤醒 CEO main session）
WAKE_TEXT="🔔 [CEO验收] 任务 ${SESSION} 已${STATUS}

📋 ${TASK_TITLE}
📁 ${PROJECT_NAME}
${SUMMARY}

请立即执行验收流程：
1. 按 proposals/ 中的验证方案逐项检查
2. 验收通过 → 部署 + webhook 通知投资人
3. 验收失败 → 创建修复任务
4. 检查任务队列，启动下一个任务"

WAKE_RESULT=$(curl -s -w "\n%{http_code}" -X POST http://127.0.0.1:18789/hooks/wake \
    -H "Authorization: Bearer wali-hooks-2026" \
    -H "Content-Type: application/json" \
    -d "$(jq -n --arg text "$WAKE_TEXT" --arg mode "now" '{text: $text, mode: $mode}')" 2>&1)
WAKE_HTTP=$(echo "$WAKE_RESULT" | tail -1)
echo "[防线3] OpenClaw hooks/wake HTTP=$WAKE_HTTP"

echo "=========================================="
echo "[notify] 三层防线全部执行完毕"
echo "[notify] 防线1=Webhook(${WEBHOOK_HTTP}) 防线2=TASK.md 防线3=Collector+Wake(${WAKE_HTTP})"
echo "=========================================="
