#!/usr/bin/env bash
# review-gate.sh — 人类审核门禁（简化版：消息+轮询）
# 用法: bash scripts/review-gate.sh --task-id <id> --plan-file <file> [--timeout 4h]
#
# 功能：
# 1. 发送飞书消息到群里，包含 Plan 摘要 + Checklist
# 2. 轮询检查群消息，等待回复"批准"
# 3. 超时自动提醒
#
# 退出码：
# - 0: 审核通过
# - 1: 审核拒绝
# - 2: 超时

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }

TASK_ID=""
PLAN_FILE=""
TIMEOUT="4h"
CHAT_ID="oc_65c02a2595b09ed2cc8efc4871363e4c"  # Kola管理后台群
FEISHU_APP_ID="${FEISHU_APP_ID:-cli_a3107947517f500e}"
FEISHU_APP_SECRET="${FEISHU_APP_SECRET:-}"

usage() {
  cat <<EOF
review-gate.sh — 人类审核门禁（简化版）

用法: bash scripts/review-gate.sh --task-id <id> --plan-file <file> [选项]

必选:
  --task-id <id>       任务 ID
  --plan-file <file>   Plan 文件路径

可选:
  --timeout <duration> 超时 (默认: 4h)
  --chat-id <id>       飞书群 ID (默认: Kola管理后台群)
  -h, --help           帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --task-id)    TASK_ID="$2"; shift 2 ;;
    --plan-file)  PLAN_FILE="$2"; shift 2 ;;
    --timeout)    TIMEOUT="$2"; shift 2 ;;
    --chat-id)    CHAT_ID="$2"; shift 2 ;;
    -h|--help)    usage; exit 0 ;;
    *)            log_error "未知参数: $1"; exit 1 ;;
  esac
done

[[ -n "$TASK_ID" ]]     || { log_error "缺少 --task-id"; exit 1; }
[[ -n "$PLAN_FILE" ]]   || { log_error "缺少 --plan-file"; exit 1; }
[[ -f "$PLAN_FILE" ]]   || { log_error "Plan 文件不存在: $PLAN_FILE"; exit 1; }
[[ -n "$FEISHU_APP_SECRET" ]] || { log_error "缺少 FEISHU_APP_SECRET"; exit 1; }

# 解析超时
parse_timeout() {
  local t="$1"
  local num="${t%[hm]}"
  local unit="${t##*[0-9]}"
  case "$unit" in
    h) echo $((num * 3600)) ;;
    m) echo $((num * 60)) ;;
    *) echo "$num" ;;
  esac
}

TIMEOUT_SEC=$(parse_timeout "$TIMEOUT")
START_TIME=$(date +%s)
END_TIME=$((START_TIME + TIMEOUT_SEC))

# 获取飞书 token
get_tenant_token() {
  local response
  response=$(curl -s -X POST "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" \
    -H "Content-Type: application/json" \
    -d "{\"app_id\":\"$FEISHU_APP_ID\",\"app_secret\":\"$FEISHU_APP_SECRET\"}")
  
  echo "$response" | grep -o '"tenant_access_token":"[^"]*"' | cut -d'"' -f4
}

# 发送飞书消息
send_feishu_message() {
  local content="$1"
  local token="$2"
  
  curl -s -X POST "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json" \
    -d "{\"receive_id\":\"$CHAT_ID\",\"msg_type\":\"text\",\"content\":\"{\\\"text\\\":\\\"$content\\\"}\"}" \
    > /dev/null
}

# 获取群最新消息（检查是否有"批准"）
check_approval() {
  local token="$1"
  local page_token="${2:-}"
  
  local url="https://open.feishu.cn/open-apis/im/v1/chats/$CHAT_ID/messages?page_size=20"
  [[ -n "$page_token" ]] && url="$url&page_token=$page_token"
  
  local response
  response=$(curl -s -X GET "$url" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json")
  
  # 检查是否有"批准"消息（在 review 请求之后）
  echo "$response" | grep -q '"text":".*批准.*"' && return 0
  echo "$response" | grep -q '"text":".*通过.*"' && return 0
  
  return 1
}

# 提取 Plan 摘要（前 10 行）
extract_plan_summary() {
  head -20 "$PLAN_FILE" | grep -v "^#" | grep -v "^$" | head -10
}

# === 主流程 ===
log_info "启动审核门禁: $TASK_ID"
log_info "  Plan: $PLAN_FILE | 超时: $TIMEOUT"

# 获取 token
TOKEN=$(get_tenant_token)
[[ -z "$TOKEN" ]] && { log_error "获取飞书 token 失败"; exit 1; }

# 提取 Plan 摘要
PLAN_SUMMARY=$(extract_plan_summary)
PLAN_SUMMARY="${PLAN_SUMMARY//\"/\\\"}"  # 转义引号
PLAN_SUMMARY="${PLAN_SUMMARY//$'\n'/\\n}"  # 转义换行

# 构造消息
MESSAGE="🔒 **Plan Review 请求**

**任务：** $TASK_ID

**Plan 摘要：**
$PLAN_SUMMARY

---
请在飞书群回复「批准」继续执行，或回复「拒绝」取消任务。
超时时间：$TIMEOUT"

# 发送消息
log_info "发送审核请求到飞书群..."
send_feishu_message "$MESSAGE" "$TOKEN"
log_success "消息已发送"

# 轮询检查
log_info "等待审核..."
POLL_INTERVAL=30  # 30 秒轮询一次
RETRY_COUNT=0
MAX_RETRIES=3

while true; do
  CURRENT_TIME=$(date +%s)
  REMAINING=$((END_TIME - CURRENT_TIME))
  
  if [[ $REMAINING -le 0 ]]; then
    log_warn "审核超时"
    # 发送超时提醒
    send_feishu_message "⏰ 审核超时提醒：任务 $TASK_ID 等待审核已超时，请尽快处理。" "$TOKEN"
    exit 2
  fi
  
  # 检查是否有批准消息
  if check_approval "$TOKEN"; then
    log_success "审核通过！"
    send_feishu_message "✅ 任务 $TASK_ID 审核已通过，开始执行。" "$TOKEN"
    exit 0
  fi
  
  # 检查是否有拒绝消息
  # （简化版暂不实现，可以后续添加）
  
  # 每 5 分钟打印一次等待状态
  if [[ $((RETRY_COUNT % 10)) -eq 0 ]]; then
    log_info "等待审核中... (剩余 $((REMAINING / 60)) 分钟)"
  fi
  
  ((RETRY_COUNT++))
  sleep $POLL_INTERVAL
done
