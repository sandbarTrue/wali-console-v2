#!/usr/bin/env bash
# review-card.sh — 人类审核门禁（完整版：交互卡片）
# 用法: bash scripts/review-card.sh --task-id <id> --plan-file <file> [--timeout 4h]
#
# 功能：
# 1. 发送飞书交互卡片到群里，包含"批准"和"拒绝"按钮
# 2. 监听回调 URL，等待按钮点击
# 3. 超时自动提醒
#
# 依赖：
# - event-daemon 需要启动 /api/review-callback 端点
# - 飞书应用需要启用卡片回调

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }

TASK_ID=""
PLAN_FILE=""
TIMEOUT="4h"
CHAT_ID="oc_65c02a2595b09ed2cc8efc4871363e4c"
CALLBACK_URL="${REVIEW_CALLBACK_URL:-http://localhost:3850/api/review-callback}"
FEISHU_APP_ID="${FEISHU_APP_ID:-cli_a3107947517f500e}"
FEISHU_APP_SECRET="${FEISHU_APP_SECRET:-}"

usage() {
  cat <<EOF
review-card.sh — 人类审核门禁（完整版：交互卡片）

用法: bash scripts/review-card.sh --task-id <id> --plan-file <file> [选项]

必选:
  --task-id <id>       任务 ID
  --plan-file <file>   Plan 文件路径

可选:
  --timeout <duration> 超时 (默认: 4h)
  --chat-id <id>       飞书群 ID
  -h, --help           帮助

说明:
  - 发送带按钮的交互卡片
  - 需要飞书应用启用卡片回调
  - 需要 event-daemon 启动 /api/review-callback 端点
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

# 获取飞书 token
get_tenant_token() {
  curl -s -X POST "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" \
    -H "Content-Type: application/json" \
    -d "{\"app_id\":\"$FEISHU_APP_ID\",\"app_secret\":\"$FEISHU_APP_SECRET\"}" | \
    jq -r '.tenant_access_token // empty'
}

# 构造交互卡片 JSON
build_card_json() {
  local task_id="$1"
  local plan_summary="$2"

  # 注意：实际使用时需要转义特殊字符
  cat <<EOF
{
  "type": "interactive",
  "config": {
    "wide_screen_mode": true
  },
  "header": {
    "title": {
      "tag": "plain_text",
      "content": "🔒 Plan Review 请求"
    },
    "template": "blue"
  },
  "elements": [
    {
      "tag": "div",
      "text": {
        "tag": "lark_md",
        "content": "**任务：** $task_id\n\n**Plan 摘要：**\n$plan_summary"
      }
    },
    {
      "tag": "hr"
    },
    {
      "tag": "action",
      "actions": [
        {
          "tag": "button",
          "text": {
            "tag": "plain_text",
            "content": "✅ 批准"
          },
          "type": "primary",
          "value": {
            "task_id": "$task_id",
            "action": "approve"
          }
        },
        {
          "tag": "button",
          "text": {
            "tag": "plain_text",
            "content": "❌ 拒绝"
          },
          "type": "danger",
          "value": {
            "task_id": "$task_id",
            "action": "reject"
          }
        }
      ]
    },
    {
      "tag": "note",
      "elements": [
        {
          "tag": "plain_text",
          "content": "超时时间：$TIMEOUT"
        }
      ]
    }
  ]
}
EOF
}

# 发送交互卡片
send_interactive_card() {
  local card_json="$1"
  local token="$2"

  # 转义 JSON
  local content
  content=$(echo "$card_json" | jq -c '.')

  curl -s -X POST "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json" \
    -d "{\"receive_id\":\"$CHAT_ID\",\"msg_type\":\"interactive\",\"content\":$content}" | \
    jq -r '.data.message_id // empty'
}

# 检查审核状态（轮询回调状态文件）
check_review_status() {
  local task_id="$1"
  local status_file="/tmp/review-status-${task_id}.json"

  if [[ -f "$status_file" ]]; then
    local status
    status=$(jq -r '.status' "$status_file")
    echo "$status"
    return 0
  fi

  echo "pending"
}

# === 主流程 ===
log_info "启动交互卡片审核: $TASK_ID"
log_info "  Plan: $PLAN_FILE | 超时: $TIMEOUT"

# 获取 token
TOKEN=$(get_tenant_token)
[[ -z "$TOKEN" ]] && { log_error "获取飞书 token 失败"; exit 1; }

# 提取 Plan 摘要（前 5 行）
PLAN_SUMMARY=$(head -10 "$PLAN_FILE" | grep -v "^#" | grep -v "^$" | head -5 | jq -Rs '.' | jq -r '.')

# 构造卡片
CARD_JSON=$(build_card_json "$TASK_ID" "$PLAN_SUMMARY")

# 发送卡片
log_info "发送交互卡片..."
MESSAGE_ID=$(send_interactive_card "$CARD_JSON" "$TOKEN")

if [[ -z "$MESSAGE_ID" ]]; then
  log_warn "发送交互卡片失败，降级到普通消息"
  # 降级到 review-gate.sh 的消息+轮询模式
  exec bash "$(dirname "$0")/review-gate.sh" --task-id "$TASK_ID" --plan-file "$PLAN_FILE" --timeout "$TIMEOUT"
fi

log_success "卡片已发送: $MESSAGE_ID"
log_info "等待审核..."

# 轮询检查审核状态
TIMEOUT_SEC=$(echo "$TIMEOUT" | sed 's/h/*3600/;s/m/*60/' | bc)
START_TIME=$(date +%s)
END_TIME=$((START_TIME + TIMEOUT_SEC))

while true; do
  CURRENT_TIME=$(date +%s)
  REMAINING=$((END_TIME - CURRENT_TIME))

  if [[ $REMAINING -le 0 ]]; then
    log_warn "审核超时"
    exit 2
  fi

  STATUS=$(check_review_status "$TASK_ID")

  case "$STATUS" in
    approved)
      log_success "审核通过！"
      rm -f "/tmp/review-status-${TASK_ID}.json"
      exit 0
      ;;
    rejected)
      log_warn "审核被拒绝"
      rm -f "/tmp/review-status-${TASK_ID}.json"
      exit 1
      ;;
    pending)
      # 继续等待
      ;;
  esac

  if [[ $((REMAINING % 300)) -eq 0 ]]; then
    log_info "等待审核中... (剩余 $((REMAINING / 60)) 分钟)"
  fi

  sleep 10
done
