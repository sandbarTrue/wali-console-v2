#!/usr/bin/env bash
# verify-runner.sh — Checklist 验证执行器（Phase A: 只支持 auto 类型）
# 用法: bash scripts/verify-runner.sh --checklist <file> [--json]
#
# 功能：
# 1. 读取 checklist JSON 文件
# 2. 执行所有 auto 类型的检查项
# 3. 输出验证结果

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }

CHECKLIST_FILE=""
OUTPUT_JSON=false

usage() {
  cat <<EOF
verify-runner.sh — Checklist 验证执行器

用法: bash scripts/verify-runner.sh --checklist <file> [选项]

必选:
  --checklist <file>   Checklist JSON 文件路径

可选:
  --json               输出 JSON 格式
  -h, --help           帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --checklist) CHECKLIST_FILE="$2"; shift 2 ;;
    --json)      OUTPUT_JSON=true; shift ;;
    -h|--help)   usage; exit 0 ;;
    *)           log_error "未知参数: $1"; exit 1 ;;
  esac
done

[[ -n "$CHECKLIST_FILE" ]] || { log_error "缺少 --checklist"; exit 1; }
[[ -f "$CHECKLIST_FILE" ]] || { log_error "Checklist 文件不存在: $CHECKLIST_FILE"; exit 1; }

# 检查 jq 是否存在
if ! command -v jq &> /dev/null; then
  log_error "需要 jq 命令，请先安装: apt install jq"
  exit 1
fi

# 读取 checklist
TASK_ID=$(jq -r '.taskId' "$CHECKLIST_FILE")
ITEMS=$(jq -c '.items[]' "$CHECKLIST_FILE")

log_info "开始验证任务: $TASK_ID"

# 结果数组
RESULTS="[]"
PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0

# 执行单个检查项
run_check() {
  local item="$1"
  local id=$(echo "$item" | jq -r '.id')
  local type=$(echo "$item" | jq -r '.type')
  local desc=$(echo "$item" | jq -r '.description')

  log_info "执行检查项 [$id]: $desc"

  if [[ "$type" != "auto" ]]; then
    log_warn "跳过非 auto 类型: $type"
    SKIP_COUNT=$((SKIP_COUNT + 1))
    RESULTS=$(echo "$RESULTS" | jq --arg id "$id" --arg type "$type" '. + [{"id": $id, "type": $type, "status": "skipped", "reason": "type_not_supported"}]')
    return 0
  fi

  local command=$(echo "$item" | jq -r '.command // empty')
  local expected=$(echo "$item" | jq -r '.expectedOutput // empty')

  if [[ -z "$command" ]]; then
    log_error "auto 类型缺少 command 字段"
    FAIL_COUNT=$((FAIL_COUNT + 1))
    RESULTS=$(echo "$RESULTS" | jq --arg id "$id" '. + [{"id": $id, "status": "failed", "error": "missing_command"}]')
    return 1
  fi

  # 执行命令
  local output=""
  local exit_code=0
  output=$(eval "$command" 2>&1) || exit_code=$?

  # 检查结果
  local status="passed"
  local result_info=""

  if [[ $exit_code -ne 0 ]]; then
    status="failed"
    result_info="exit_code=$exit_code"
  elif [[ -n "$expected" ]]; then
    if ! echo "$output" | grep -qE "$expected"; then
      status="failed"
      result_info="output_not_match"
    fi
  fi

  if [[ "$status" == "passed" ]]; then
    log_success "[$id] ✅ PASS"
    PASS_COUNT=$((PASS_COUNT + 1))
  else
    log_error "[$id] ❌ FAIL: $result_info"
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi

  RESULTS=$(echo "$RESULTS" | jq --arg id "$id" --arg status "$status" --arg output "$output" '. + [{"id": $id, "status": $status, "output": $output}]')
}

# 遍历所有检查项
while IFS= read -r item; do
  run_check "$item"
done <<< "$ITEMS"

# 输出结果
log_info "验证完成: $PASS_COUNT 通过, $FAIL_COUNT 失败, $SKIP_COUNT 跳过"

# 生成 JSON 结果
RESULT_JSON=$(jq -n \
  --arg taskId "$TASK_ID" \
  --argjson results "$RESULTS" \
  --argjson passCount "$PASS_COUNT" \
  --argjson failCount "$FAIL_COUNT" \
  --argjson skipCount "$SKIP_COUNT" \
  '{
    taskId: $taskId,
    timestamp: (now | todate),
    summary: {
      total: ($passCount + $failCount + $skipCount),
      passed: $passCount,
      failed: $failCount,
      skipped: $skipCount
    },
    results: $results
  }')

# 写入 reports/ 目录（与 API 保持一致）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPORTS_DIR="$(dirname "$SCRIPT_DIR")/reports"
mkdir -p "$REPORTS_DIR"

TIMESTAMP=$(date +%Y%m%d-%H%M%S)
REPORT_FILE="$REPORTS_DIR/${TASK_ID}-${TIMESTAMP}.json"
echo "$RESULT_JSON" > "$REPORT_FILE"
log_success "验证报告已保存: $REPORT_FILE"

if $OUTPUT_JSON; then
  echo "$RESULT_JSON"
else
  echo ""
  echo "=== 验证结果 ==="
  echo "任务: $TASK_ID"
  echo "通过: $PASS_COUNT"
  echo "失败: $FAIL_COUNT"
  echo "跳过: $SKIP_COUNT"
  echo "报告: $REPORT_FILE"
  echo ""

  if [[ $FAIL_COUNT -gt 0 ]]; then
    log_error "存在失败的检查项"
    exit 1
  fi
fi
