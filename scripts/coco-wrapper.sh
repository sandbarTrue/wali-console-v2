#!/usr/bin/env bash
# coco-wrapper.sh — 带可靠回调的 Coco 启动器
# 用法: bash scripts/coco-wrapper.sh --task-id <id> --prompt-file <file> --project <dir> [--model gpt-5.2] [--timeout 15m]
#
# 解决的问题: Coco 超时退出时回调代码不执行，导致任务完成无通知
# 方案: 用 trap EXIT 确保不管怎么退出都写 task-done 文件

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

TASK_ID=""
PROMPT_FILE=""
PROJECT_DIR=""
MODEL="gpt-5.2"
TIMEOUT="15m"
WEBHOOK_URL="${COCO_WEBHOOK:-https://open.larkoffice.com/open-apis/bot/v2/hook/4c1aafca-75c6-413e-94f5-5e917348ba12}"
LOG_DIR="/tmp"

usage() {
  cat <<EOF
coco-wrapper.sh — 带可靠回调的 Coco 启动器

用法: bash scripts/coco-wrapper.sh --task-id <id> --prompt-file <file> --project <dir> [选项]

必选:
  --task-id <id>       任务 ID
  --prompt-file <file> Prompt 文件路径
  --project <dir>      项目目录

可选:
  --model <name>       模型名 (默认: gpt-5.2)
  --timeout <duration> 超时 (默认: 15m)
  --webhook <url>      飞书 webhook (完成后通知)
  -h, --help           帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --task-id)   TASK_ID="$2"; shift 2 ;;
    --prompt-file) PROMPT_FILE="$2"; shift 2 ;;
    --project)   PROJECT_DIR="$2"; shift 2 ;;
    --model)     MODEL="$2"; shift 2 ;;
    --timeout)   TIMEOUT="$2"; shift 2 ;;
    --webhook)   WEBHOOK_URL="$2"; shift 2 ;;
    -h|--help)   usage; exit 0 ;;
    *)           die "未知参数: $1" ;;
  esac
done

[[ -n "$TASK_ID" ]]     || die "缺少 --task-id"
[[ -n "$PROMPT_FILE" ]] || die "缺少 --prompt-file"
[[ -n "$PROJECT_DIR" ]] || die "缺少 --project"
[[ -f "$PROMPT_FILE" ]] || die "prompt 文件不存在: $PROMPT_FILE"
[[ -d "$PROJECT_DIR" ]] || die "项目目录不存在: $PROJECT_DIR"

DONE_FILE="/tmp/task-done-${TASK_ID}.json"
LOG_FILE="${LOG_DIR}/coco-${TASK_ID}.log"
START_TIME=$(date +%s)
START_ISO=$(date -Iseconds)

# === 核心: trap EXIT 确保回调必执行 ===
cleanup() {
  local exit_code=$?
  local end_time=$(date +%s)
  local duration=$((end_time - START_TIME))
  local status="done"
  [[ $exit_code -ne 0 ]] && status="failed"
  
  # 写 task-done 文件
  cat > "$DONE_FILE" << DONEEOF
{
  "task": "${TASK_ID}",
  "status": "${status}",
  "exit_code": ${exit_code},
  "duration_seconds": ${duration},
  "model": "${MODEL}",
  "start": "${START_ISO}",
  "end": "$(date -Iseconds)",
  "log": "${LOG_FILE}"
}
DONEEOF

  log_info "回调文件已写入: $DONE_FILE (status=$status, ${duration}s)"

  # 发送飞书通知（如果有 webhook）
  if [[ -n "$WEBHOOK_URL" ]]; then
    local emoji="✅"
    [[ "$status" == "failed" ]] && emoji="❌"
    curl -s -X POST "$WEBHOOK_URL" \
      -H 'Content-Type: application/json' \
      -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"${emoji} Coco 任务完成: ${TASK_ID}\\n状态: ${status}\\n耗时: ${duration}s\\n模型: ${MODEL}\"}}" \
      >/dev/null 2>&1 || true
  fi

  # 发送 Event Bus 事件
  curl -s -X POST http://127.0.0.1:3850/event \
    -H 'Content-Type: application/json' \
    -d "{\"type\":\"coco.completed\",\"taskId\":\"${TASK_ID}\",\"data\":{\"status\":\"${status}\",\"duration\":${duration},\"model\":\"${MODEL}\"}}" \
    >/dev/null 2>&1 || true
}
trap cleanup EXIT

# === 执行 ===
log_info "启动 Coco 任务: $TASK_ID"
log_info "  模型: $MODEL | 超时: $TIMEOUT | 项目: $PROJECT_DIR"

cd "$PROJECT_DIR"
PROMPT=$(cat "$PROMPT_FILE")
/root/.local/bin/coco -c "model.name=${MODEL}" --yolo -p --query-timeout "$TIMEOUT" "$PROMPT" > "$LOG_FILE" 2>&1
