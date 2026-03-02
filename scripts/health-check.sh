#!/usr/bin/env bash
# health-check.sh — 系统健康检查（输出 JSON）
# 用法: bash scripts/health-check.sh [--json] [-h|--help]
set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*" >&2; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*" >&2; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

usage() {
  cat <<'EOF'
用法: health-check.sh [选项]

选项:
  --json           输出 JSON（默认）
  -h, --help       显示帮助

说明:
  - 检查 event-daemon: curl http://localhost:3850/health (失败则尝试 /queue)
  - 检查 vault 目录: vault/ 存在且可写
  - 检查 plans 目录: plans/ 存在
  - 检查 task-queue: /root/.openclaw/workspace/task-queue.json 存在且 JSON 合法

输出:
  纯 JSON 到 stdout:
  {"services":[{"name":"event-daemon","status":"up","latency_ms":12}],"overall":"healthy"}
EOF
}

OUTPUT_FORMAT="json"
parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --json)
        OUTPUT_FORMAT="json"; shift ;;
      -h|--help)
        usage; exit 0 ;;
      *)
        die "未知参数: $1（使用 --help 查看）" ;;
    esac
  done
}

json_escape() {
  local s="$1"
  if command -v python3 >/dev/null 2>&1; then
    python3 - <<'PY' "$s"
import json,sys
print(json.dumps(sys.argv[1])[1:-1])
PY
    return 0
  fi

  # fallback（尽力保证可用）
  printf '%s' "$s" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e ':a;N;$!ba;s/\n/\\n/g'
}

to_ms() {
  # 输入：秒（可能带小数），输出：毫秒整数
  local seconds="$1"
  awk -v s="$seconds" 'BEGIN{ printf("%d", (s*1000)+0.5) }'
}

SERVICES_JSON=()

append_service() {
  local name="$1"
  local status="$2" # up|down|slow
  local latency_ms="${3:-}"
  local error="${4:-}"

  local obj
  obj="{\"name\":\"$(json_escape "$name")\",\"status\":\"$(json_escape "$status")\""
  if [[ -n "$latency_ms" ]]; then
    obj+=",\"latency_ms\":${latency_ms}"
  fi
  if [[ -n "$error" ]]; then
    obj+=",\"error\":\"$(json_escape "$error")\""
  fi
  obj+="}"
  SERVICES_JSON+=("$obj")
}

PROBE_STATUS=""
PROBE_LATENCY_MS=""
PROBE_ERROR=""

probe_http() {
  local url="$1"
  PROBE_STATUS="down"
  PROBE_LATENCY_MS=""
  PROBE_ERROR=""

  local out
  # 绕过系统代理访问 localhost
  if ! out=$(NO_PROXY='*' curl -sS -m 5 -o /dev/null -w '%{http_code} %{time_total}' "$url" 2>/dev/null); then
    PROBE_ERROR="curl_failed"
    return 1
  fi

  local code time_total
  code="${out%% *}"
  time_total="${out#* }"
  PROBE_LATENCY_MS="$(to_ms "$time_total")"

  if [[ "$code" =~ ^[23][0-9][0-9]$ ]]; then
    if [[ "$PROBE_LATENCY_MS" -gt 1000 ]]; then
      PROBE_STATUS="slow"
    else
      PROBE_STATUS="up"
    fi
    return 0
  fi

  PROBE_ERROR="http_${code}"
  return 1
}

check_event_daemon() {
  local base="http://localhost:3850"

  if probe_http "${base}/health"; then
    append_service "event-daemon" "$PROBE_STATUS" "$PROBE_LATENCY_MS"
    [[ "$PROBE_STATUS" == "up" ]]
    return $?
  fi

  # /health 不通时再尝试 /queue
  probe_http "${base}/queue" || true
  if [[ -n "$PROBE_LATENCY_MS" ]]; then
    append_service "event-daemon" "$PROBE_STATUS" "$PROBE_LATENCY_MS" "$PROBE_ERROR"
  else
    append_service "event-daemon" "$PROBE_STATUS" "" "$PROBE_ERROR"
  fi

  [[ "$PROBE_STATUS" == "up" ]]
}

validate_json_file() {
  local file="$1"
  if command -v node >/dev/null 2>&1; then
    node -e 'const fs=require("fs"); JSON.parse(fs.readFileSync(process.argv[1],"utf8"));' "$file" >/dev/null 2>&1
    return $?
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; json.load(open(sys.argv[1],"r",encoding="utf-8"))' "$file" >/dev/null 2>&1
    return $?
  fi
  return 1
}

main() {
  parse_args "$@"
  [[ "$OUTPUT_FORMAT" == "json" ]] || die "仅支持 --json 输出"

  local overall="healthy"

  # 1) event-daemon
  if ! check_event_daemon; then
    overall="degraded"
  else
    # check_event_daemon 已 append
    local last="${SERVICES_JSON[-1]}"
    if [[ "$last" == *'"status":"slow"'* ]]; then
      overall="degraded"
    fi
  fi

  # 2) vault
  if [[ -d "vault" && -w "vault" ]]; then
    append_service "vault" "up"
  else
    append_service "vault" "down" "" "missing_or_not_writable"
    overall="degraded"
  fi

  # 3) plans
  if [[ -d "plans" ]]; then
    append_service "plans" "up"
  else
    append_service "plans" "down" "" "missing"
    overall="degraded"
  fi

  # 4) task-queue
  local task_queue_file="/root/.openclaw/workspace/task-queue.json"
  if [[ -f "$task_queue_file" ]]; then
    if validate_json_file "$task_queue_file"; then
      append_service "task-queue" "up"
    else
      append_service "task-queue" "down" "" "invalid_json"
      overall="degraded"
    fi
  else
    append_service "task-queue" "down" "" "missing"
    overall="degraded"
  fi

  local services_joined
  local IFS=,
  services_joined="${SERVICES_JSON[*]}"

  printf '{"services":[%s],"overall":"%s"}\n' "$services_joined" "$overall"
}

main "$@"
