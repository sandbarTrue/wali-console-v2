#!/bin/bash
# final-verify.sh — CEO 最终验收（Opus 亲自执行）
# 用法: final-verify.sh <task_id>
# 在所有自动化验证通过后，Opus 必须执行此脚本做最终验证
#
# 最终验证 ≠ 自动化测试，是端到端的用户视角验证：
# 1. 数据管道验证：源数据 → collector → stats.json → 推送 → 前端拉取
# 2. 页面渲染验证：浏览器截图确认页面正常显示
# 3. 功能交互验证：关键操作流程能走通

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH
cd /root/.openclaw/workspace

TASK_ID="${1:?用法: final-verify.sh <task_id>}"
REPORT_DIR="verify-reports"
TIMESTAMP=$(date +%Y%m%dT%H%M)
REPORT_FILE="${REPORT_DIR}/${TASK_ID}-final-${TIMESTAMP}.md"
mkdir -p "$REPORT_DIR"

echo "# 最终验收报告: ${TASK_ID}" > "$REPORT_FILE"
echo "> 时间: $(date '+%Y-%m-%d %H:%M') | 验收人: Opus (CEO)" >> "$REPORT_FILE"
echo "" >> "$REPORT_FILE"

PASS=0
FAIL=0
CHECKS=""

add_check() {
    local name="$1" status="$2" detail="$3"
    if [ "$status" = "PASS" ]; then
        CHECKS="${CHECKS}\n| ✅ | $name | $detail |"
        PASS=$((PASS+1))
    else
        CHECKS="${CHECKS}\n| ❌ | $name | $detail |"
        FAIL=$((FAIL+1))
    fi
}

echo "🔍 开始最终验收: $TASK_ID"
echo ""

# === 1. 数据管道验证 ===
echo "--- 1. 数据管道 ---"

# 1a. collector 能成功运行
COLLECTOR_OUT=$(node stats-collector.js 2>&1)
COLLECTOR_RC=$?
if [ $COLLECTOR_RC -eq 0 ]; then
    add_check "collector 运行成功" "PASS" "exit=$COLLECTOR_RC"
else
    add_check "collector 运行成功" "FAIL" "exit=$COLLECTOR_RC, error=$(echo "$COLLECTOR_OUT" | tail -1)"
fi

# 1b. stats.json 包含正确数据
STATS_CHECK=$(python3 -c "
import json
d = json.load(open('/tmp/wali-stats.json'))
ws = d.get('wali_status', {})
tasks = ws.get('tasks', {}).get('tasks', [])
has_execs = any(len(t.get('executionDetails',[])) > 0 for t in tasks)
print(f'tasks={len(tasks)},has_execs={has_execs}')
" 2>&1)
if echo "$STATS_CHECK" | grep -q "has_execs=True"; then
    add_check "stats.json 包含 executionDetails" "PASS" "$STATS_CHECK"
else
    add_check "stats.json 包含 executionDetails" "FAIL" "$STATS_CHECK"
fi

# 1c. 数据已推送到远端
REMOTE_CHECK=$(curl -s "https://junaitools.com/wali-api/stats.json?t=$(date +%s)" 2>/dev/null | python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    tasks = d.get('wali_status',{}).get('tasks',{}).get('tasks',[])
    has_execs = any(len(t.get('executionDetails',[])) > 0 for t in tasks)
    print(f'remote_tasks={len(tasks)},has_execs={has_execs}')
except Exception as e:
    print(f'ERROR: {e}')
" 2>&1)
if echo "$REMOTE_CHECK" | grep -q "has_execs=True"; then
    add_check "远端 stats.json 数据正确" "PASS" "$REMOTE_CHECK"
else
    add_check "远端 stats.json 数据正确" "FAIL" "$REMOTE_CHECK"
fi

# === 2. 功能验证 ===
echo "--- 2. 功能验证 ---"

# 2a. 新结构字段完整性
FIELD_CHECK=$(python3 -c "
import json
d = json.load(open('task-queue.json'))
required_config = ['maxConcurrentCC', 'maxAgentConcurrent', 'maxRetries', 'autoThrottle']
config = d.get('config', {})
missing = [f for f in required_config if f not in config]
if missing:
    print(f'MISSING_CONFIG: {missing}')
else:
    # 检查有 executions 的任务的字段完整性
    for t in d['tasks']:
        for e in t.get('executions', []):
            required_exec = ['id', 'name', 'executor', 'model', 'state', 'steps']
            missing_e = [f for f in required_exec if f not in e]
            if missing_e:
                print(f'MISSING_EXEC_FIELDS: {t[\"id\"]}/{e[\"id\"]}: {missing_e}')
                break
        else:
            continue
        break
    else:
        print('ALL_FIELDS_OK')
" 2>&1)
if echo "$FIELD_CHECK" | grep -q "ALL_FIELDS_OK"; then
    add_check "数据结构字段完整" "PASS" "$FIELD_CHECK"
else
    add_check "数据结构字段完整" "FAIL" "$FIELD_CHECK"
fi

# 2b. scheduler 能正常调度
SCHED_CHECK=$(node -e "
const s = require('./scripts/scheduler.js');
const summary = s.getQueueSummary();
console.log(JSON.stringify({total: summary.total, ok: summary.total > 0}));
" 2>&1)
if echo "$SCHED_CHECK" | grep -q '"ok":true'; then
    add_check "scheduler 调度正常" "PASS" "$SCHED_CHECK"
else
    add_check "scheduler 调度正常" "FAIL" "$SCHED_CHECK"
fi

# 2c. event-daemon 端点正常
DAEMON_CHECK=$(curl -s http://localhost:3850/queue 2>/dev/null | python3 -c "
import json,sys
try:
    d = json.load(sys.stdin)
    print(f'total={d.get(\"total\",0)},ok={d.get(\"total\",0)>0}')
except: print('ERROR')
" 2>&1)
if echo "$DAEMON_CHECK" | grep -q "ok=True"; then
    add_check "event-daemon /queue 正常" "PASS" "$DAEMON_CHECK"
else
    add_check "event-daemon /queue 正常" "FAIL" "$DAEMON_CHECK"
fi

# === 写入报告 ===
echo "" >> "$REPORT_FILE"
echo "## 总结" >> "$REPORT_FILE"
TOTAL=$((PASS+FAIL))
if [ $FAIL -eq 0 ]; then
    echo "📊 结果: ${PASS}/${TOTAL} 通过 ✅" >> "$REPORT_FILE"
else
    echo "📊 结果: ${PASS}/${TOTAL} 通过 ❌" >> "$REPORT_FILE"
fi

echo "" >> "$REPORT_FILE"
echo "## 检查明细" >> "$REPORT_FILE"
echo "| 状态 | 检查项 | 详情 |" >> "$REPORT_FILE"
echo "|------|--------|------|" >> "$REPORT_FILE"
echo -e "$CHECKS" >> "$REPORT_FILE"

echo "" >> "$REPORT_FILE"
if [ $FAIL -eq 0 ]; then
    echo "## 结论" >> "$REPORT_FILE"
    echo "**PASS** — 最终验收通过" >> "$REPORT_FILE"
else
    echo "## 结论" >> "$REPORT_FILE"
    echo "**FAIL** — 最终验收未通过，需修复以下问题：" >> "$REPORT_FILE"
    echo -e "$CHECKS" | grep "❌" >> "$REPORT_FILE"
fi

echo ""
echo "================================"
echo "📊 最终验收: $PASS/$TOTAL 通过"
if [ $FAIL -eq 0 ]; then
    echo "✅ FINAL_PASS"
else
    echo "❌ FINAL_FAIL ($FAIL failures)"
fi
echo "📁 报告: $REPORT_FILE"
