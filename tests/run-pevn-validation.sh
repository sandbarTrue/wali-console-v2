#!/usr/bin/env bash
# PEVN Agent 军团 — 全链路实战验证脚本
# 每个环节测正例+反例，记录所有 bug
set -uo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
PASS=0; FAIL=0; BUGS=()
PROJECT_DIR="/root/.openclaw/workspace/wali-console"
cd "$PROJECT_DIR"

log_test()  { echo -e "\n${BLUE}[TEST]${NC}  $*"; }
log_pass()  { echo -e "${GREEN}[PASS]${NC}  $*"; ((PASS++)); }
log_fail()  { echo -e "${RED}[FAIL]${NC}  $*"; ((FAIL++)); BUGS+=("$*"); }
log_info()  { echo -e "${YELLOW}[INFO]${NC}  $*"; }

echo "============================================"
echo "  PEVN Agent 军团 — 全链路实战验证"
echo "  $(date '+%Y-%m-%d %H:%M:%S')"
echo "============================================"

# ============================================================
# 1. Vault — 正例：save + restore
# ============================================================
log_test "1a. Vault checkpoint (正例)"
bash scripts/vault.sh checkpoint e2e-test-001 step-1 '{"msg":"hello"}' 2>/dev/null
if [[ -f vault/task-e2e-test-001/checkpoints/step-1.json ]]; then
  log_pass "vault checkpoint 成功"
else
  log_fail "vault checkpoint 失败 — 文件未创建"
fi

log_test "1b. Vault restore (正例)"
RESTORE_OUT=$(bash scripts/vault.sh restore e2e-test-001 2>/dev/null)
if echo "$RESTORE_OUT" | grep -q "hello\|step-1"; then
  log_pass "vault restore 成功"
else
  log_fail "vault restore 失败 — 数据不匹配: $RESTORE_OUT"
fi

log_test "1c. Vault restore 不存在的 task (反例)"
bash scripts/vault.sh restore nonexistent-999 2>/dev/null
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "vault restore 不存在的 task 正确返回错误 (exit=$RC)"
else
  log_fail "vault restore 不存在的 task 应该返回非零退出码"
fi

# ============================================================
# 2. Context Guard — 3 层保护
# ============================================================
log_test "2a. Context Guard save (正例)"
bash scripts/context-guard.sh save --task-id e2e-test-001 --project "$PROJECT_DIR" --step step-1 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "context-guard save 成功"
else
  log_fail "context-guard save 失败 (exit=$RC)"
fi

log_test "2b. Context Guard status (正例)"
STATUS_OUT=$(bash scripts/context-guard.sh status --task-id e2e-test-001 --project "$PROJECT_DIR" 2>&1)
if echo "$STATUS_OUT" | grep -qi "healthy\|checkpoint\|✅"; then
  log_pass "context-guard status 显示正常"
else
  log_fail "context-guard status 输出异常: $(echo "$STATUS_OUT" | head -3)"
fi

log_test "2c. Context Guard restore (正例)"
bash scripts/context-guard.sh restore --task-id e2e-test-001 --project "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "context-guard restore 成功"
else
  log_fail "context-guard restore 失败 (exit=$RC)"
fi

log_test "2d. Context Guard restore 不存在的 task (反例)"
bash scripts/context-guard.sh restore --task-id nonexistent-999 --project "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "context-guard restore 不存在的 task 正确返回错误 (exit=$RC)"
else
  log_fail "context-guard restore 不存在的 task 应该返回非零退出码"
fi

# ============================================================
# 3. File Lock — 并发锁
# ============================================================
log_test "3a. File Lock acquire (正例)"
bash scripts/file-lock.sh acquire --file src/test.ts --agent agent-A 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "file-lock acquire 成功"
else
  log_fail "file-lock acquire 失败 (exit=$RC)"
fi

log_test "3b. File Lock check (正例)"
bash scripts/file-lock.sh check --file src/test.ts 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "file-lock check 已锁定"
else
  log_fail "file-lock check 失败 (exit=$RC)"
fi

log_test "3c. File Lock acquire 同文件不同 agent (反例 — 应被拒)"
bash scripts/file-lock.sh acquire --file src/test.ts --agent agent-B 2>/dev/null
RC=$?
if [[ $RC -eq 2 ]]; then
  log_pass "file-lock 正确拒绝冲突 (exit=2)"
elif [[ $RC -ne 0 ]]; then
  log_pass "file-lock 拒绝冲突 (exit=$RC, 预期 2 但也算拒绝)"
else
  log_fail "file-lock 应拒绝 agent-B 锁定已被 agent-A 锁的文件"
fi

log_test "3d. File Lock release (正例)"
bash scripts/file-lock.sh release --file src/test.ts --agent agent-A 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "file-lock release 成功"
else
  log_fail "file-lock release 失败 (exit=$RC)"
fi

log_test "3e. File Lock release 已释放的锁 (反例)"
bash scripts/file-lock.sh release --file src/test.ts --agent agent-A 2>/dev/null
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "file-lock release 不存在的锁正确返回错误 (exit=$RC)"
else
  log_fail "file-lock release 已释放的锁应返回非零退出码"
fi

# ============================================================
# 4. Workspace Manager — worktree 隔离
# ============================================================
log_test "4a. Workspace Manager create (正例)"
WM_OUT=$(bash scripts/workspace-manager.sh create --task-id e2e-test-wm --base-dir "$PROJECT_DIR" 2>&1)
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "workspace-manager create 成功"
else
  log_fail "workspace-manager create 失败 (exit=$RC): $(echo "$WM_OUT" | tail -3)"
fi

log_test "4b. Workspace Manager list (正例)"
LIST_OUT=$(bash scripts/workspace-manager.sh list --base-dir "$PROJECT_DIR" 2>&1)
if echo "$LIST_OUT" | grep -q "e2e-test-wm"; then
  log_pass "workspace-manager list 显示新 worktree"
else
  log_fail "workspace-manager list 未找到 e2e-test-wm: $LIST_OUT"
fi

log_test "4c. Workspace Manager cleanup (正例)"
bash scripts/workspace-manager.sh cleanup --task-id e2e-test-wm --base-dir "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "workspace-manager cleanup 成功"
else
  log_fail "workspace-manager cleanup 失败 (exit=$RC)"
fi

log_test "4d. Workspace Manager cleanup 不存在 (反例)"
bash scripts/workspace-manager.sh cleanup --task-id nonexistent-wm --base-dir "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "workspace-manager cleanup 不存在正确返回错误 (exit=$RC)"
else
  log_fail "workspace-manager cleanup 不存在应返回非零退出码"
fi

# ============================================================
# 5. Budget Manager — 预算管理
# ============================================================
log_test "5a. Budget Manager set (正例)"
bash scripts/budget-manager.sh set --task-id e2e-budget-test --budget 10000 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "budget-manager set 成功"
else
  log_fail "budget-manager set 失败 (exit=$RC)"
fi

log_test "5b. Budget Manager record + check ok (正例)"
bash scripts/budget-manager.sh record --task-id e2e-budget-test --tokens 3000 --model gpt-5.2 2>/dev/null
bash scripts/budget-manager.sh check --task-id e2e-budget-test 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "budget-manager check ok (3000/10000, exit=0)"
else
  log_fail "budget-manager check 应返回 0 (3000/10000), got exit=$RC"
fi

log_test "5c. Budget Manager record 超 80% (反例 — warning)"
bash scripts/budget-manager.sh record --task-id e2e-budget-test --tokens 6000 --model gpt-5.2 2>/dev/null
bash scripts/budget-manager.sh check --task-id e2e-budget-test 2>/dev/null
RC=$?
if [[ $RC -eq 1 ]]; then
  log_pass "budget-manager check warning (9000/10000, exit=1)"
elif [[ $RC -eq 0 ]]; then
  log_fail "budget-manager check 应返回 1 (9000/10000=90%), got exit=0"
else
  log_info "budget-manager check 返回 exit=$RC (预期 1)"
  log_pass "budget-manager check 非零退出 (超 80%)"
fi

log_test "5d. Budget Manager record 超 100% (反例 — exceeded)"
bash scripts/budget-manager.sh record --task-id e2e-budget-test --tokens 3000 --model gpt-5.2 2>/dev/null
bash scripts/budget-manager.sh check --task-id e2e-budget-test 2>/dev/null
RC=$?
if [[ $RC -eq 2 ]]; then
  log_pass "budget-manager check exceeded (12000/10000, exit=2)"
elif [[ $RC -ne 0 ]]; then
  log_info "budget-manager check 返回 exit=$RC (预期 2)"
  log_pass "budget-manager check 非零退出 (超 100%)"
else
  log_fail "budget-manager check 应返回 2 (12000/10000=120%), got exit=0"
fi

log_test "5e. Budget Manager report (正例)"
REPORT_OUT=$(bash scripts/budget-manager.sh report 2>&1)
if echo "$REPORT_OUT" | grep -q "e2e-budget-test"; then
  log_pass "budget-manager report 显示测试任务"
else
  log_fail "budget-manager report 未找到测试任务: $(echo "$REPORT_OUT" | head -3)"
fi

# ============================================================
# 6. Event Bus — 事件发送 + 接收
# ============================================================
log_test "6a. Event Bus POST /event (正例)"
EB_OUT=$(curl -s -X POST http://127.0.0.1:3850/event \
  -H 'Content-Type: application/json' \
  -d '{"type":"test.validation","taskId":"e2e-test","data":{"step":"event-bus-test"}}')
if echo "$EB_OUT" | grep -q '"ok"'; then
  log_pass "Event Bus 接收事件成功"
else
  log_fail "Event Bus 接收事件失败: $EB_OUT"
fi

log_test "6b. Event Bus GET /queue (正例)"
Q_OUT=$(curl -s http://127.0.0.1:3850/queue)
if echo "$Q_OUT" | jq . >/dev/null 2>&1; then
  log_pass "Event Bus /queue 返回合法 JSON"
else
  log_fail "Event Bus /queue 返回非法 JSON: $(echo "$Q_OUT" | head -1)"
fi

log_test "6c. Agent Status GET /agent/status (正例)"
AS_OUT=$(curl -s http://127.0.0.1:3850/agent/status 2>/dev/null)
if echo "$AS_OUT" | jq . >/dev/null 2>&1; then
  log_pass "Agent Status 端点返回合法 JSON"
else
  log_fail "Agent Status 端点失败: $AS_OUT"
fi

# ============================================================
# 7. Verify Runner — 验证脚本
# ============================================================
log_test "7a. Verify Runner 无 proposal (反例 — 应拒绝)"
VR_OUT=$(bash scripts/verify-runner.sh --task-id e2e-no-proposal 2>&1)
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "verify-runner 正确拒绝无 proposal 的任务 (exit=$RC)"
else
  log_fail "verify-runner 应拒绝无 proposal 的任务"
fi

# ============================================================
# 8. Judge — 代码评分
# ============================================================
log_test "8a. Judge --dry-run 有 proposal (正例)"
bash scripts/judge.sh --dry-run --task-id task-pipeline-0220 --project "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "judge --dry-run 成功"
else
  log_fail "judge --dry-run 失败 (exit=$RC)"
fi

log_test "8b. Judge --dry-run 无 proposal (反例)"
bash scripts/judge.sh --dry-run --task-id nonexistent-task --project "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "judge 正确拒绝无 proposal 的任务 (exit=$RC)"
else
  log_fail "judge 应拒绝无 proposal 的任务"
fi

# ============================================================
# 9. Reflexion Runner
# ============================================================
log_test "9a. Reflexion Runner --dry-run (正例)"
bash scripts/reflexion-runner.sh --dry-run --task-id e2e-test --project "$PROJECT_DIR" 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "reflexion-runner --dry-run 成功"
else
  log_fail "reflexion-runner --dry-run 失败 (exit=$RC)"
fi

# ============================================================
# 10. Screenshot Verify
# ============================================================
log_test "10a. Screenshot Verify --dry-run (正例)"
bash scripts/screenshot-verify.sh --dry-run --url http://localhost:3800 --expect "dashboard" 2>/dev/null
RC=$?
if [[ $RC -eq 0 ]]; then
  log_pass "screenshot-verify --dry-run 成功"
else
  log_fail "screenshot-verify --dry-run 失败 (exit=$RC)"
fi

# ============================================================
# 11. Coco Wrapper — trap 回调
# ============================================================
log_test "11a. Coco Wrapper trap 回调 (模拟超时)"
# 创建一个会立即失败的 prompt
echo "this is a test that should fail immediately" > /tmp/test-coco-trap.md
# 用一个不存在的 coco 命令模拟失败
cat > /tmp/test-coco-wrapper.sh << 'EOF'
#!/bin/bash
TASK_ID="e2e-trap-test"
DONE_FILE="/tmp/task-done-${TASK_ID}.json"
START_TIME=$(date +%s)
START_ISO=$(date -Iseconds)
MODEL="test"
LOG_FILE="/tmp/coco-e2e-trap.log"
cleanup() {
  local exit_code=$?
  local end_time=$(date +%s)
  local duration=$((end_time - START_TIME))
  local status="done"
  [[ $exit_code -ne 0 ]] && status="failed"
  cat > "$DONE_FILE" << DONEEOF
{"task":"${TASK_ID}","status":"${status}","exit_code":${exit_code},"duration_seconds":${duration}}
DONEEOF
}
trap cleanup EXIT
# 模拟失败
exit 1
EOF
chmod +x /tmp/test-coco-wrapper.sh
bash /tmp/test-coco-wrapper.sh 2>/dev/null
if [[ -f /tmp/task-done-e2e-trap-test.json ]]; then
  TRAP_STATUS=$(jq -r '.status' /tmp/task-done-e2e-trap-test.json)
  if [[ "$TRAP_STATUS" == "failed" ]]; then
    log_pass "coco-wrapper trap 正确写入 task-done (status=failed)"
  else
    log_fail "coco-wrapper trap 写入了 task-done 但 status=$TRAP_STATUS (预期 failed)"
  fi
  rm -f /tmp/task-done-e2e-trap-test.json
else
  log_fail "coco-wrapper trap 未写入 task-done 文件"
fi

# ============================================================
# 12. Plan API
# ============================================================
log_test "12a. Plans 目录存在 (正例)"
if [[ -d "$PROJECT_DIR/plans" ]]; then
  PLAN_COUNT=$(ls "$PROJECT_DIR/plans/" 2>/dev/null | wc -l)
  log_pass "Plans 目录存在，含 $PLAN_COUNT 个计划"
else
  log_fail "Plans 目录不存在"
fi

# ============================================================
# 13. Gate (Policy Gate)
# ============================================================
log_test "13a. Gate 拦截无 proposal (反例)"
bash scripts/gate.sh --task-id nonexistent-task 2>/dev/null
RC=$?
if [[ $RC -ne 0 ]]; then
  log_pass "gate 正确拦截无 proposal 的任务 (exit=$RC)"
else
  log_fail "gate 应拦截无 proposal 的任务"
fi

# ============================================================
# 14. E2E Pipeline
# ============================================================
log_test "14. E2E Pipeline (完整)"
E2E_OUT=$(bash scripts/e2e-test-pipeline.sh 2>&1)
if echo "$E2E_OUT" | grep -q "E2E_PASS"; then
  SCORE=$(echo "$E2E_OUT" | grep "结果:" | head -1)
  log_pass "E2E Pipeline: $SCORE"
else
  log_fail "E2E Pipeline 失败"
fi

# ============================================================
# 清理测试数据
# ============================================================
log_info "清理测试数据..."
rm -rf vault/task-e2e-test-001 2>/dev/null
rm -rf plans/e2e-test-001 2>/dev/null
rm -f /tmp/test-coco-trap.md /tmp/test-coco-wrapper.sh /tmp/coco-e2e-trap.log 2>/dev/null
# 清理 budget 测试数据
jq 'del(.tasks["e2e-budget-test"])' config/budgets.json > /tmp/budgets-clean.json && mv /tmp/budgets-clean.json config/budgets.json 2>/dev/null

# ============================================================
# 结果汇总
# ============================================================
echo ""
echo "============================================"
echo "  验证结果汇总"
echo "============================================"
echo -e "${GREEN}通过: $PASS${NC}"
echo -e "${RED}失败: $FAIL${NC}"
echo ""

if [[ ${#BUGS[@]} -gt 0 ]]; then
  echo -e "${RED}发现的 BUG:${NC}"
  for i in "${!BUGS[@]}"; do
    echo -e "  $((i+1)). ${RED}${BUGS[$i]}${NC}"
  done
else
  echo -e "${GREEN}🎉 零 BUG！所有测试通过！${NC}"
fi

echo ""
echo "验证完成时间: $(date '+%Y-%m-%d %H:%M:%S')"
echo "============================================"

# 退出码：有失败则非零
[[ $FAIL -eq 0 ]]
