#!/usr/bin/env bash
# file-lock.sh — 简单文件锁（用于多 Agent 并发避免冲突）
# 用法:
#   bash scripts/file-lock.sh acquire --file <path> --agent <id> [--timeout 300]
#   bash scripts/file-lock.sh release --file <path> --agent <id>
#   bash scripts/file-lock.sh check --file <path>
#   bash scripts/file-lock.sh list

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

LOCK_DIR="/tmp/pevn-locks"
DEFAULT_TTL_SEC=300

usage() {
  cat <<'EOF'
文件锁 — 锁文件存储在 /tmp/pevn-locks/，支持 TTL 超时自动释放（默认 5 分钟）

用法:
  bash scripts/file-lock.sh acquire --file <path> --agent <id> [--timeout 300]
  bash scripts/file-lock.sh release --file <path> --agent <id>
  bash scripts/file-lock.sh check --file <path>
  bash scripts/file-lock.sh list

说明:
  - acquire: 创建/续租锁；若锁被他人持有且未过期，退出码=2
  - release: 释放锁；要求 agent 与持有者一致
  - check: 检查锁状态；若锁存在且未过期，退出码=0；否则退出码=1
  - list: 列出所有未过期锁（会顺带清理过期锁）

选项:
  --timeout <sec>  TTL 秒数（默认 300）
  -h, --help       显示帮助
EOF
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少依赖: $1"
}

lock_key() {
  # 使用 sha1(file_path) 作为文件名，避免路径字符问题
  local f="$1"
  printf '%s' "$f" | sha1sum | awk '{print $1}'
}

emit_event() {
  local type="$1"; shift
  local agent="$1"; shift
  local data_json="$1"; shift || true

  local payload
  payload=$(cat <<EOF
{"type":"${type}","taskId":"${agent}","data":${data_json},"timestamp":$(date +%s%3N)}
EOF
)

  curl -sS -m 2 -X POST "http://127.0.0.1:3850/event" \
    -H "Content-Type: application/json" \
    -d "$payload" >/dev/null 2>&1 || true
}

emit_agent_message() {
  # 发送 Agent 间消息（若 event-daemon 支持 /agent/message）
  # 用法: emit_agent_message <from> <to> <type> <data_json>
  local from="$1"; shift
  local to="$1"; shift
  local msg_type="$1"; shift
  local data_json="$1"; shift || true

  local payload
  payload=$(cat <<EOF
{"from":"${from}","to":"${to}","type":"${msg_type}","data":${data_json}}
EOF
)

  curl -sS -m 2 -X POST "http://127.0.0.1:3850/agent/message" \
    -H "Content-Type: application/json" \
    -d "$payload" >/dev/null 2>&1 || true
}

now_ts() { date +%s; }

lock_path_for_file() {
  local f="$1"
  local key
  key=$(lock_key "$f")
  echo "${LOCK_DIR}/${key}.json"
}

is_expired() {
  local lock_path="$1"
  local now="$2"
  local exp
  exp=$(jq -r '.expires_at // 0' "$lock_path" 2>/dev/null || echo 0)
  [[ "$now" -ge "$exp" ]]
}

read_field() {
  local lock_path="$1"
  local jq_expr="$2"
  jq -r "$jq_expr" "$lock_path" 2>/dev/null || echo ""
}

cleanup_if_expired() {
  local lock_path="$1"
  local now="$2"

  [[ -f "$lock_path" ]] || return 0
  if is_expired "$lock_path" "$now"; then
    local agent file
    agent=$(read_field "$lock_path" '.agent // ""')
    file=$(read_field "$lock_path" '.file // ""')
    rm -f "$lock_path" || true
    if [[ -n "$agent" ]]; then
      emit_event "lock.released" "$agent" "{\"file\":\"$file\",\"reason\":\"expired\"}"
    fi
  fi
}

cmd_acquire() {
  local file="$1"
  local agent="$2"
  local ttl="$3"

  mkdir -p "$LOCK_DIR"
  local lp
  lp=$(lock_path_for_file "$file")

  local now exp
  now=$(now_ts)
  exp=$((now + ttl))

  if [[ -f "$lp" ]]; then
    cleanup_if_expired "$lp" "$now"
  fi

  if [[ -f "$lp" ]]; then
    local holder
    holder=$(read_field "$lp" '.agent // ""')
    if [[ "$holder" == "$agent" ]]; then
      # 续租
      local tmp
      tmp="${lp}.tmp.$$"
      jq --argjson expires "$exp" '.expires_at = $expires' "$lp" > "$tmp"
      mv "$tmp" "$lp"
      emit_event "lock.acquired" "$agent" "{\"file\":\"$file\",\"ttl_sec\":$ttl,\"mode\":\"renew\"}"
      log_success "✅ 锁续租成功: $file (agent=$agent, ttl=${ttl}s)"
      return 0
    fi

    local holder_exp
    holder_exp=$(read_field "$lp" '.expires_at // 0')
    log_warn "文件已被锁定: $file"
    log_warn "  holder=$holder  expires_at=$holder_exp"

    # additive：向 event-daemon 报告冲突（事件 + agent 消息），不影响原退出码
    emit_event "conflict.detected" "$agent" "{\"file\":\"$file\",\"requester\":\"$agent\",\"holder\":\"$holder\",\"holder_expires_at\":$holder_exp,\"reason\":\"lock_held\"}"
    if [[ -n "$holder" ]]; then
      emit_agent_message "file-lock" "$agent" "conflict" "{\"file\":\"$file\",\"requester\":\"$agent\",\"holder\":\"$holder\",\"holder_expires_at\":$holder_exp,\"reason\":\"lock_held\"}"
      emit_agent_message "file-lock" "$holder" "conflict" "{\"file\":\"$file\",\"requester\":\"$agent\",\"holder\":\"$holder\",\"holder_expires_at\":$holder_exp,\"reason\":\"lock_held\"}"
    fi
    return 2
  fi

  local host pid
  host=$(hostname 2>/dev/null || echo unknown)
  pid=$$

  local tmp
  tmp="${lp}.tmp.$$"
  cat > "$tmp" <<EOF
{
  "file": "${file}",
  "agent": "${agent}",
  "host": "${host}",
  "pid": ${pid},
  "created_at": ${now},
  "expires_at": ${exp}
}
EOF
  mv "$tmp" "$lp"

  emit_event "lock.acquired" "$agent" "{\"file\":\"$file\",\"ttl_sec\":$ttl,\"mode\":\"new\"}"
  log_success "✅ 加锁成功: $file (agent=$agent, ttl=${ttl}s)"
}

cmd_release() {
  local file="$1"
  local agent="$2"
  local lp
  lp=$(lock_path_for_file "$file")

  [[ -f "$lp" ]] || die "锁不存在: $file"
  local holder
  holder=$(read_field "$lp" '.agent // ""')
  [[ "$holder" == "$agent" ]] || die "锁持有者不匹配: holder=$holder agent=$agent"

  rm -f "$lp"
  emit_event "lock.released" "$agent" "{\"file\":\"$file\"}"
  log_success "✅ 解锁成功: $file (agent=$agent)"
}

cmd_check() {
  local file="$1"
  local lp now
  lp=$(lock_path_for_file "$file")
  now=$(now_ts)

  if [[ ! -f "$lp" ]]; then
    log_info "未加锁: $file"
    return 1
  fi

  cleanup_if_expired "$lp" "$now"
  if [[ ! -f "$lp" ]]; then
    log_info "未加锁: $file (已清理过期锁)"
    return 1
  fi

  local holder exp
  holder=$(read_field "$lp" '.agent // ""')
  exp=$(read_field "$lp" '.expires_at // 0')
  log_warn "已加锁: $file"
  log_warn "  holder=$holder  expires_at=$exp"
  return 0
}

cmd_list() {
  mkdir -p "$LOCK_DIR"
  local now
  now=$(now_ts)

  local files
  files=$(ls "$LOCK_DIR"/*.json 2>/dev/null || true)
  if [[ -z "$files" ]]; then
    log_warn "无活跃锁"
    return 0
  fi

  local count=0
  for lp in $files; do
    [[ -f "$lp" ]] || continue
    cleanup_if_expired "$lp" "$now"
    [[ -f "$lp" ]] || continue

    local file agent exp
    file=$(read_field "$lp" '.file // ""')
    agent=$(read_field "$lp" '.agent // ""')
    exp=$(read_field "$lp" '.expires_at // 0')
    count=$((count + 1))
    echo "- $file  (agent=$agent, expires_at=$exp)"
  done

  if [[ $count -eq 0 ]]; then
    log_warn "无活跃锁"
  else
    log_success "✅ 共 $count 个"
  fi
}

parse_args() {
  CMD="${1:-}"
  shift || true

  if [[ -z "$CMD" || "$CMD" == "-h" || "$CMD" == "--help" ]]; then
    usage
    exit 0
  fi

  FILE_PATH=""
  AGENT_ID=""
  TTL="$DEFAULT_TTL_SEC"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --file)
        FILE_PATH="${2:-}"; shift 2 ;;
      --agent)
        AGENT_ID="${2:-}"; shift 2 ;;
      --timeout)
        TTL="${2:-}"; shift 2 ;;
      -h|--help)
        usage; exit 0 ;;
      *)
        die "未知参数: $1" ;;
    esac
  done

  case "$CMD" in
    acquire)
      [[ -n "$FILE_PATH" ]] || die "缺少 --file"
      [[ -n "$AGENT_ID" ]] || die "缺少 --agent"
      ;;
    release)
      [[ -n "$FILE_PATH" ]] || die "缺少 --file"
      [[ -n "$AGENT_ID" ]] || die "缺少 --agent"
      ;;
    check)
      [[ -n "$FILE_PATH" ]] || die "缺少 --file"
      ;;
    list)
      ;;
    *)
      die "未知命令: $CMD" ;;
  esac
}

main() {
  require_cmd sha1sum
  require_cmd jq
  require_cmd curl

  parse_args "$@"

  case "$CMD" in
    acquire) cmd_acquire "$FILE_PATH" "$AGENT_ID" "$TTL" ;;
    release) cmd_release "$FILE_PATH" "$AGENT_ID" ;;
    check)   cmd_check "$FILE_PATH" ;;
    list)    cmd_list ;;
  esac
}

main "$@"
