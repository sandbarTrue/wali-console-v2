#!/bin/bash
# verify.sh — 自动验收脚本 (v2 - 支持验收报告生成)
# 用法: verify.sh <task_id> [--dry-run]
#
# 从 proposal 文件读取 verify YAML 块，自动执行检查。
# 输出到 /tmp/verify-results/<task_id>/
# 同时生成验收报告到 verify-reports/

set -euo pipefail

TASK_ID="${1:-}"
DRY_RUN=false

# 解析参数
shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    *)
      shift
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RESULT_DIR="/tmp/verify-results/${TASK_ID}"
PROPOSALS_DIR="/root/.openclaw/workspace/proposals"
WORKSPACE="/root/.openclaw/workspace"
VERIFY_REPORTS_DIR="/root/.openclaw/workspace/verify-reports"

if [ -z "$TASK_ID" ]; then
  echo "❌ 用法: verify.sh <task_id> [--dry-run]"
  exit 1
fi

# 初始化结果目录
mkdir -p "$RESULT_DIR"
mkdir -p "$VERIFY_REPORTS_DIR"
RESULT_FILE="$RESULT_DIR/result.json"

echo "🔍 验收开始: $TASK_ID"
echo "================================"

# 读取 proposal 文件
PROPOSAL_FILE=""
if [ -f "$PROPOSALS_DIR/${TASK_ID}.md" ]; then
  PROPOSAL_FILE="$PROPOSALS_DIR/${TASK_ID}.md"
elif [ -f "$PROPOSALS_DIR/${TASK_ID}/proposal.md" ]; then
  PROPOSAL_FILE="$PROPOSALS_DIR/${TASK_ID}/proposal.md"
fi

if [ -z "$PROPOSAL_FILE" ]; then
  echo "⚠️ 无 proposal 文件，跳过验收"
  echo '{"pass":false,"error":"no proposal file"}' > "$RESULT_FILE"
  exit 1
fi

echo "📄 Proposal: $PROPOSAL_FILE"

# 使用 Python 脚本解析 verify YAML 块
VERIFY_DATA=$(python3 "$SCRIPT_DIR/parse_verify.py" "$PROPOSAL_FILE")

# 检查解析结果
if echo "$VERIFY_DATA" | python3 -c "import sys,json; d=json.load(sys.stdin); sys.exit(0 if d.get('error') else 1)" 2>/dev/null; then
  ERROR_MSG=$(echo "$VERIFY_DATA" | python3 -c "import sys,json; print(json.load(sys.stdin).get('error',''))")
  echo "⚠️ 解析 verify 块失败: $ERROR_MSG"
  echo "{\"pass\":false,\"error\":\"$ERROR_MSG\"}" > "$RESULT_FILE"
  exit 1
fi

VERIFY_TYPE=$(echo "$VERIFY_DATA" | python3 -c "import sys,json; print(json.load(sys.stdin).get('type',''))")
CHECKS_COUNT=$(echo "$VERIFY_DATA" | python3 -c "import sys,json; print(len(json.load(sys.stdin).get('checks',[])))")

echo "📋 Verify 类型: $VERIFY_TYPE | 检查项: $CHECKS_COUNT"

# --dry-run 模式：只输出检查项，不执行
if [ "$DRY_RUN" = "true" ]; then
  echo ""
  echo "--- DRY RUN MODE ---"
  echo "$VERIFY_DATA" | python3 -c "
import sys
import json
data = json.load(sys.stdin)
for check in data.get('checks', []):
    print(f\"check found: {check.get('name', 'unnamed')}\")
    print(f\"  run: {check.get('run', '')}\")
    if check.get('expect') is not None:
        print(f\"  expect: {check.get('expect')}\")
    if check.get('expect_gte') is not None:
        print(f\"  expect_gte: {check.get('expect_gte')}\")
    if check.get('expect_not') is not None:
        print(f\"  expect_not: {check.get('expect_not')}\")
    if check.get('expect_oneof') is not None:
        print(f\"  expect_oneof: {check.get('expect_oneof')}\")
"
  echo "--- END DRY RUN ---"
  exit 0
fi

# 执行检查
RESULT_OUTPUT=$(python3 "$SCRIPT_DIR/run_verify.py" "$VERIFY_DATA" "$VERIFY_TYPE" "$WORKSPACE" "$RESULT_FILE")

# 从 Python 输出提取变量
TOTAL=$(echo "$RESULT_OUTPUT" | grep "__TOTAL__=" | cut -d= -f2 || echo "0")
PASSED=$(echo "$RESULT_OUTPUT" | grep "__PASSED__=" | cut -d= -f2 || echo "0")
FAILED=$(echo "$RESULT_OUTPUT" | grep "__FAILED__=" | cut -d= -f2 || echo "0")
NEEDS_MANUAL=$(echo "$RESULT_OUTPUT" | grep "__NEEDS_MANUAL__=" | cut -d= -f2 || echo "false")
NEEDS_BROWSER=$(echo "$RESULT_OUTPUT" | grep "__NEEDS_BROWSER__=" | cut -d= -f2 || echo "false")

# 判断是否通过
PASS=true
if [ "$FAILED" -gt 0 ]; then
  PASS=false
elif [ "$NEEDS_MANUAL" = "True" ] || [ "$NEEDS_MANUAL" = "true" ]; then
  PASS=false
elif [ "$NEEDS_BROWSER" = "True" ] || [ "$NEEDS_BROWSER" = "true" ]; then
  PASS=false
fi

echo "================================"
echo "📊 结果: $PASSED/$TOTAL 通过"

if [ "$PASS" = "true" ]; then
  echo "✅ PASS"
else
  if [ "$NEEDS_MANUAL" = "True" ] || [ "$NEEDS_MANUAL" = "true" ]; then
    echo "⏳ PENDING_REVIEW (需要人工验收)"
  elif [ "$NEEDS_BROWSER" = "True" ] || [ "$NEEDS_BROWSER" = "true" ]; then
    echo "⏳ PENDING_REVIEW (需要浏览器验收)"
  else
    echo "❌ FAIL"
  fi
fi

echo "📁 证据: $RESULT_DIR/"

# ========================================
# 生成验收报告
# ========================================
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
REPORT_FILE="$VERIFY_REPORTS_DIR/${TASK_ID}-${TIMESTAMP}.md"

# 获取任务信息
TASK_INFO=$(python3 << PYEOF
import json
import sys

queue_file = '/root/.openclaw/workspace/task-queue.json'
task_id = '$TASK_ID'

try:
    with open(queue_file, 'r') as f:
        data = json.load(f)
    
    task = next((t for t in data.get('tasks', []) if t['id'] == task_id), None)
    if task:
        print(json.dumps({
            'name': task.get('name', '?'),
            'executions_count': len(task.get('executions', [])),
            'latest_executor': task.get('executions', [{}])[-1].get('executor', '?') if task.get('executions') else '?',
            'latest_model': task.get('executions', [{}])[-1].get('model', '?') if task.get('executions') else '?'
        }))
    else:
        print(json.dumps({'name': task_id, 'executions_count': 0, 'latest_executor': '?', 'latest_model': '?'}))
except Exception as e:
    print(json.dumps({'name': task_id, 'executions_count': 0, 'latest_executor': '?', 'latest_model': '?', 'error': str(e)}))
PYEOF
)

TASK_NAME=$(echo "$TASK_INFO" | python3 -c "import sys,json; print(json.load(sys.stdin).get('name','?'))")
LATEST_EXECUTOR=$(echo "$TASK_INFO" | python3 -c "import sys,json; print(json.load(sys.stdin).get('latest_executor','?'))")
LATEST_MODEL=$(echo "$TASK_INFO" | python3 -c "import sys,json; print(json.load(sys.stdin).get('latest_model','?'))")

# 读取结果详情
python3 << PYEOF
import json
from datetime import datetime

# 读取验收结果
try:
    with open('$RESULT_FILE', 'r') as f:
        result = json.load(f)
except:
    result = {'pass': False, 'checks': []}

# 生成报告
report = f"""# 验收报告: $TASK_NAME
> 时间: {datetime.utcnow().isoformat()}Z | 任务: $TASK_ID

## 总结
📊 结果: {$PASSED}/{$TOTAL} 通过 {'✅' if '$PASS' == 'true' else '❌'}

## 检查明细
| # | 检查项 | 状态 | 期望 | 实际 |
|---|--------|------|------|------|
"""

checks = result.get('checks', [])
for i, check in enumerate(checks, 1):
    name = check.get('name', 'unnamed')[:30]
    status = '✅' if check.get('pass') else '❌'
    expect = str(check.get('expect', check.get('expect_gte', check.get('expect_not', '-'))))[:20]
    actual = str(check.get('actual', '-'))[:20]
    report += f"| {i} | {name} | {status} | {expect} | {actual} |\n"

if not checks:
    report += "| - | 无检查项 | - | - | - |\n"

report += f"""
## 执行摘要
- 执行器: $LATEST_EXECUTOR + $LATEST_MODEL
- 验证类型: $VERIFY_TYPE
- 需要人工: {'是' if '$NEEDS_MANUAL' in ('True', 'true') else '否'}
- 需要浏览器: {'是' if '$NEEDS_BROWSER' in ('True', 'true') else '否'}

## 结论
{'PASS' if '$PASS' == 'true' else 'FAIL'} — {'验收通过' if '$PASS' == 'true' else '验收失败，请检查上述问题'}

---
生成时间: {datetime.utcnow().isoformat()}Z
"""

with open('$REPORT_FILE', 'w') as f:
    f.write(report)

print(f"📝 验收报告: $REPORT_FILE")
PYEOF

# 更新 task-queue.json 中的 verify_report 字段
python3 << PYEOF
import json
from datetime import datetime

queue_file = '/root/.openclaw/workspace/task-queue.json'
task_id = '$TASK_ID'
report_file = '$REPORT_FILE'

try:
    with open(queue_file, 'r') as f:
        data = json.load(f)
    
    task_idx = next((i for i, t in enumerate(data.get('tasks', [])) if t['id'] == task_id), None)
    if task_idx is not None:
        data['tasks'][task_idx]['verify_report'] = report_file
        
        with open(queue_file, 'w') as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
        print(f"✅ 已更新任务验收报告路径")
except Exception as e:
    print(f"⚠️ 更新任务失败: {e}")
PYEOF

# 更新状态机
if [ "$PASS" = "true" ]; then
  bash "$SCRIPT_DIR/task-state.sh" set "$TASK_ID" "VERIFIED" "$RESULT_FILE" 2>/dev/null || true
elif [ "$NEEDS_MANUAL" = "True" ] || [ "$NEEDS_MANUAL" = "true" ]; then
  bash "$SCRIPT_DIR/task-state.sh" set "$TASK_ID" "PENDING_REVIEW" "$RESULT_FILE" 2>/dev/null || true
elif [ "$NEEDS_BROWSER" = "True" ] || [ "$NEEDS_BROWSER" = "true" ]; then
  bash "$SCRIPT_DIR/task-state.sh" set "$TASK_ID" "PENDING_REVIEW" "$RESULT_FILE" 2>/dev/null || true
else
  bash "$SCRIPT_DIR/task-state.sh" set "$TASK_ID" "VERIFY_FAILED" "$RESULT_FILE" 2>/dev/null || true
fi

exit $( [ "$PASS" = "true" ] && echo 0 || echo 1 )
