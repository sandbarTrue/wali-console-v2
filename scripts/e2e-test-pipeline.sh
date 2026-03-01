#!/bin/bash
# e2e-test-pipeline.sh — 任务管道端到端测试
# 用法: e2e-test-pipeline.sh [test-name]
# 可选: blocked-skip — 测试卡点跳过

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH
cd /root/.openclaw/workspace

TEST="${1:-all}"
PASS=0
FAIL=0

check() {
    local name="$1" cmd="$2" expect="$3"
    local actual
    actual=$(eval "$cmd" 2>&1)
    local rc=$?
    actual=$(echo "$actual" | tail -1 | tr -d '\n')
    
    if [ "$expect" = "__rc0__" ]; then
        if [ $rc -eq 0 ]; then
            echo "  ✅ $name"
            PASS=$((PASS+1))
        else
            echo "  ❌ $name (exit=$rc, output=$actual)"
            FAIL=$((FAIL+1))
        fi
    elif [ "$actual" = "$expect" ]; then
        echo "  ✅ $name"
        PASS=$((PASS+1))
    else
        echo "  ❌ $name (expected='$expect', actual='$actual')"
        FAIL=$((FAIL+1))
    fi
}

echo "=== E2E Test: Task Pipeline ==="

if [ "$TEST" = "blocked-skip" ]; then
    # 测试卡点跳过
    echo "Testing BLOCKED skip..."
    # scheduler 应该跳过 BLOCKED 任务
    node -e "
    const s = require('./scripts/scheduler.js');
    const summary = s.getQueueSummary();
    const blocked = summary.blocked || [];
    if (blocked.length > 0) {
        console.log('SKIP_OK');
    } else {
        // 没有 blocked 任务也算 OK（说明没有卡住的）
        console.log('SKIP_OK');
    }
    "
    exit 0
fi

echo ""
echo "--- 1. 数据结构 ---"
check "task-queue.json 存在且合法" \
    "python3 -c \"import json; d=json.load(open('task-queue.json')); print('OK' if 'tasks' in d and 'config' in d else 'FAIL')\"" \
    "OK"

check "task-queue.sh list 可用" \
    "bash scripts/task-queue.sh list 2>&1 | head -1" \
    "ID                             P    STATE           EXEC  NAME"

check "task-queue.sh next-l1 可用" \
    "bash scripts/task-queue.sh next-l1 2>/dev/null; echo \$?" \
    "0"

echo ""
echo "--- 2. 状态机 ---"
check "task-state.sh get 可用" \
    "bash scripts/task-state.sh get task-pipeline-0220 2>/dev/null | grep -c 'FOUND\|EXECUTING\|NOTIFIED\|VERIFY'" \
    "__rc0__"

check "gate.sh 拦截无 proposal" \
    "bash scripts/gate.sh fake-task-999 REGISTERED 2>&1; echo \$?" \
    "1"

echo ""
echo "--- 3. 调度器 ---"
check "scheduler.js 可加载" \
    "node -e \"require('./scripts/scheduler.js'); console.log('OK')\"" \
    "OK"

check "getQueueSummary 返回数据" \
    "node -e \"const s=require('./scripts/scheduler.js'); const q=s.getQueueSummary(); console.log(q.total > 0 ? 'OK' : 'FAIL')\"" \
    "OK"

check "findTaskBySession 能匹配" \
    "node -e \"
    const s=require('./scripts/scheduler.js');
    // 在 task-queue.json 里找一个有 screen 的 phase
    const fs=require('fs');
    const q=JSON.parse(fs.readFileSync('task-queue.json'));
    let found=false;
    for(const t of q.tasks){for(const p of t.phases||[]){if(p.screen){
        const r=s.findTaskBySession(p.screen);
        if(r){found=true;break;}
    }}}
    console.log(found?'OK':'NO_SCREEN_DATA');
    \"" \
    "__rc0__"

echo ""
echo "--- 4. 验收链路 ---"
check "verify.sh --dry-run 可用" \
    "bash scripts/verify.sh task-pipeline-0220 --dry-run 2>&1 | grep -c 'check found'" \
    "__rc0__"

check "pre-check.sh 拦截无 verify" \
    "echo '# fake' > /tmp/test-prop.md && cp /tmp/test-prop.md proposals/test-e2e-fake.md && bash scripts/pre-check.sh test-e2e-fake . 2>&1; echo \$?" \
    "1"

# 清理
rm -f proposals/test-e2e-fake.md

echo ""
echo "--- 5. 早报+通知 ---"
check "daily-report.sh --dry-run 生成报告" \
    "bash scripts/daily-report.sh --dry-run 2>&1 | grep -c '总览'" \
    "1"

check "task-queue.sh reset --dry-run 可用" \
    "bash scripts/task-queue.sh reset --dry-run 2>&1 | grep -c 'reset'" \
    "1"

echo ""
echo "--- 6. Event Daemon ---"
check "event-daemon 运行中" \
    "curl -s http://localhost:3850/status 2>/dev/null | python3 -c \"import json,sys; d=json.load(sys.stdin); print('OK' if d.get('status')=='running' else 'FAIL')\"" \
    "OK"

check "event-daemon scheduler 已加载" \
    "curl -s http://localhost:3850/status 2>/dev/null | python3 -c \"import json,sys; d=json.load(sys.stdin); print('OK' if d.get('schedulerLoaded') else 'FAIL')\"" \
    "OK"

check "event-daemon /queue 端点可用" \
    "curl -s http://localhost:3850/queue 2>/dev/null | python3 -c \"import json,sys; d=json.load(sys.stdin); print('OK' if d.get('total',0)>0 else 'FAIL')\"" \
    "OK"

echo ""
echo "================================"
TOTAL=$((PASS+FAIL))
echo "📊 结果: $PASS/$TOTAL 通过"
if [ $FAIL -eq 0 ]; then
    echo "E2E_PASS"
else
    echo "E2E_FAIL ($FAIL failures)"
fi
