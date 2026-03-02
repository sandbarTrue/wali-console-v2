#!/usr/bin/env bash
# feishu-doc-sync.sh — 同步本地 Markdown 到飞书文档
# 用法: bash scripts/feishu-doc-sync.sh --file <file.md> --type <solution|plan|report> [--task-id <id>]
#
# 功能：
# 1. 如果没有 --doc-id，则创建新文档
# 2. 如果有 --doc-id，则更新现有文档
# 3. 返回飞书文档 URL

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }

FILE=""
DOC_TYPE=""
TASK_ID=""
DOC_ID=""
FEISHU_APP_ID="${FEISHU_APP_ID:-cli_a3107947517f500e}"
FEISHU_APP_SECRET="${FEISHU_APP_SECRET:-}"

usage() {
  cat <<EOF
feishu-doc-sync.sh — 同步本地 Markdown 到飞书文档

用法: bash scripts/feishu-doc-sync.sh --file <file.md> --type <type> [选项]

必选:
  --file <file>        本地 Markdown 文件路径
  --type <type>        文档类型: solution|plan|report

可选:
  --task-id <id>       任务 ID（用于标题）
  --doc-id <id>        飞书文档 ID（更新现有文档）
  -h, --help           帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --file)     FILE="$2"; shift 2 ;;
    --type)     DOC_TYPE="$2"; shift 2 ;;
    --task-id)  TASK_ID="$2"; shift 2 ;;
    --doc-id)   DOC_ID="$2"; shift 2 ;;
    -h|--help)  usage; exit 0 ;;
    *)          log_error "未知参数: $1"; exit 1 ;;
  esac
done

[[ -n "$FILE" ]]       || { log_error "缺少 --file"; exit 1; }
[[ -f "$FILE" ]]       || { log_error "文件不存在: $FILE"; exit 1; }
[[ -n "$DOC_TYPE" ]]   || { log_error "缺少 --type"; exit 1; }
[[ -n "$FEISHU_APP_SECRET" ]] || { log_error "缺少 FEISHU_APP_SECRET"; exit 1; }

# 类型映射到标题前缀
case "$DOC_TYPE" in
  solution) TYPE_LABEL="方案" ;;
  plan)     TYPE_LABEL="计划" ;;
  report)   TYPE_LABEL="报告" ;;
  *)        TYPE_LABEL="$DOC_TYPE" ;;
esac

# 获取飞书 token
get_tenant_token() {
  curl -s -X POST "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal" \
    -H "Content-Type: application/json" \
    -d "{\"app_id\":\"$FEISHU_APP_ID\",\"app_secret\":\"$FEISHU_APP_SECRET\"}" | \
    jq -r '.tenant_access_token // empty'
}

# 创建飞书文档
create_doc() {
  local title="$1"
  local token="$2"

  local response
  response=$(curl -s -X POST "https://open.feishu.cn/open-apis/docx/v1/documents" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json" \
    -d "{\"title\":\"$title\"}")

  echo "$response" | jq -r '.data.document.document_id // empty'
}

# 使用 lark-manager 写入内容
write_content() {
  local doc_id="$1"
  local file="$2"

  local lark_manager="/root/.openclaw/workspace/skills/lark-manager/scripts/lark_manager.js"

  if [[ -f "$lark_manager" ]]; then
    node "$lark_manager" edit --doc "$doc_id" --file "$file"
  else
    log_warn "lark-manager 不存在，跳过内容写入"
    return 1
  fi
}

# === 主流程 ===
log_info "同步文档到飞书: $FILE"
log_info "  类型: $DOC_TYPE | 任务: ${TASK_ID:-N/A}"

# 获取 token
TOKEN=$(get_tenant_token)
[[ -z "$TOKEN" ]] && { log_error "获取飞书 token 失败"; exit 1; }

# 生成标题
BASENAME=$(basename "$FILE" .md)
TITLE="${TYPE_LABEL}: ${TASK_ID:-$BASENAME}"

# 创建或获取文档
if [[ -z "$DOC_ID" ]]; then
  log_info "创建新文档..."
  DOC_ID=$(create_doc "$TITLE" "$TOKEN")
  [[ -z "$DOC_ID" ]] && { log_error "创建文档失败"; exit 1; }
  log_success "文档已创建: $DOC_ID"
else
  log_info "使用现有文档: $DOC_ID"
fi

# 写入内容
log_info "写入内容..."
if write_content "$DOC_ID" "$FILE"; then
  log_success "内容已写入"
else
  log_warn "内容写入失败，请手动编辑"
fi

# 输出结果
DOC_URL="https://bytedance.sg.larkoffice.com/docx/$DOC_ID"
log_success "飞书文档: $DOC_URL"

# 输出 JSON（供其他脚本使用）
jq -n \
  --arg docId "$DOC_ID" \
  --arg docUrl "$DOC_URL" \
  --arg docType "$DOC_TYPE" \
  --arg taskId "$TASK_ID" \
  '{
    docId: $docId,
    docUrl: $docUrl,
    docType: $docType,
    taskId: $taskId
  }'
