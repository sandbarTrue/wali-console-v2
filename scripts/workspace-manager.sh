#!/usr/bin/env bash
# workspace-manager.sh — 为并行 Agent 创建/合并/清理独立 git worktree
# 用法:
#   bash scripts/workspace-manager.sh create --task-id <id> --base-dir <dir>
#   bash scripts/workspace-manager.sh merge --task-id <id> --base-dir <dir>
#   bash scripts/workspace-manager.sh cleanup --task-id <id> --base-dir <dir>
#   bash scripts/workspace-manager.sh list --base-dir <dir>

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

usage() {
  cat <<'EOF'
工作区管理器 — 为并行 Agent 创建/合并/清理独立 git worktree

用法:
  bash scripts/workspace-manager.sh create --task-id <id> --base-dir <dir>
  bash scripts/workspace-manager.sh merge --task-id <id> --base-dir <dir>
  bash scripts/workspace-manager.sh cleanup --task-id <id> --base-dir <dir>
  bash scripts/workspace-manager.sh list --base-dir <dir>

说明:
  - create: 从 main 分支创建 worktree "{base-dir}-agent-{taskId}"，并自动创建分支
  - merge: 将 worktree 分支 merge 回 main（冲突会检测并返回退出码 2）
  - cleanup: 删除 worktree 与对应分支（要求 worktree 干净）
  - list: 列出 base-dir 下所有活跃的 agent worktree

通用选项:
  -h, --help  显示帮助
EOF
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少依赖: $1"
}

sanitize_id() {
  # 仅保留安全字符，其他替换为 _
  printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_'
}

emit_event() {
  # Event Bus 标准格式：{ type, taskId?, data?, timestamp? }
  local type="$1"; shift
  local task_id="$1"; shift
  local data_json="$1"; shift || true

  # event-daemon.js 没有 /health，只有 /status；这里直接尝试 POST，失败就跳过
  local payload
  payload=$(cat <<EOF
{"type":"${type}","taskId":"${task_id}","data":${data_json},"timestamp":$(date +%s%3N)}
EOF
)

  curl -sS -m 2 -X POST "http://127.0.0.1:3850/event" \
    -H "Content-Type: application/json" \
    -d "$payload" >/dev/null 2>&1 || true
}

resolve_base_dir() {
  local input="$1"
  [[ -d "$input" ]] || die "目录不存在: $input"
  require_cmd git

  local top
  top=$(git -C "$input" rev-parse --show-toplevel 2>/dev/null) || die "不是 git 仓库: $input"
  echo "$top"
}

ensure_clean_worktree() {
  local dir="$1"
  local dirty
  dirty=$(git -C "$dir" status --porcelain)
  [[ -z "$dirty" ]] || die "工作区有未提交改动，拒绝继续: $dir"
}

worktree_exists() {
  local base_dir="$1"
  local wt_path="$2"
  git -C "$base_dir" worktree list --porcelain | awk 'BEGIN{p=""} $1=="worktree"{p=$2} END{}' >/dev/null 2>&1 || true
  git -C "$base_dir" worktree list --porcelain | awk -v target="$wt_path" '$1=="worktree"{p=$2} $1=="worktree" && $2==target{found=1} END{exit(found?0:1)}'
}

get_worktree_branch() {
  local base_dir="$1"
  local wt_path="$2"
  git -C "$base_dir" worktree list --porcelain | awk -v target="$wt_path" '
    $1=="worktree"{p=$2; b=""}
    $1=="branch"{b=$2}
    p==target && b!=""{print b; exit 0}
  '
}

cmd_create() {
  local task_id="$1"
  local base_dir="$2"
  local task_id_safe branch wt_path

  task_id_safe=$(sanitize_id "$task_id")
  branch="agent/${task_id_safe}"
  wt_path="${base_dir}-agent-${task_id_safe}"

  # 已存在则视为幂等成功
  if worktree_exists "$base_dir" "$wt_path"; then
    log_warn "worktree 已存在: $wt_path"
    log_info "  分支: $(get_worktree_branch "$base_dir" "$wt_path" || echo "(unknown)")"
    emit_event "workspace.created" "$task_id_safe" "{\"baseDir\":\"$base_dir\",\"path\":\"$wt_path\",\"branch\":\"$branch\",\"mode\":\"existing\"}"
    log_success "✅ create 完成"
    return 0
  fi

  log_info "[1/3] 检查主仓库状态..."
  if [[ -n "$(git -C "$base_dir" status --porcelain)" ]]; then
    log_warn "主仓库存在未提交改动（create 仍继续，merge 时会强制要求干净）: $base_dir"
  fi

  log_info "[2/3] 创建 worktree: $wt_path"
  if git -C "$base_dir" show-ref --verify --quiet "refs/heads/$branch"; then
    # 分支存在：直接基于该分支挂载 worktree
    git -C "$base_dir" worktree add "$wt_path" "$branch" >/dev/null
  else
    # 分支不存在：从 main 创建分支并挂载
    git -C "$base_dir" worktree add -b "$branch" "$wt_path" main >/dev/null
  fi

  log_info "[3/3] 发送事件 workspace.created"
  emit_event "workspace.created" "$task_id_safe" "{\"baseDir\":\"$base_dir\",\"path\":\"$wt_path\",\"branch\":\"$branch\"}"
  log_success "✅ create 完成: $wt_path"
}

cmd_merge() {
  local task_id="$1"
  local base_dir="$2"
  local task_id_safe branch wt_path

  task_id_safe=$(sanitize_id "$task_id")
  branch="agent/${task_id_safe}"
  wt_path="${base_dir}-agent-${task_id_safe}"

  worktree_exists "$base_dir" "$wt_path" || die "worktree 不存在: $wt_path"
  git -C "$base_dir" show-ref --verify --quiet "refs/heads/$branch" || die "分支不存在: $branch"

  log_info "[1/4] 校验 worktree 干净: $wt_path"
  ensure_clean_worktree "$wt_path"

  log_info "[2/4] 确保在 main 分支进行合并"
  local cur
  cur=$(git -C "$base_dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
  if [[ "$cur" != "main" ]]; then
    # 如果 main 已在其他 worktree checkout，会失败并提示
    git -C "$base_dir" switch main >/dev/null 2>&1 || git -C "$base_dir" checkout main >/dev/null 2>&1 || die "无法切换到 main（可能已在其他 worktree checkout）: $base_dir"
  fi
  if [[ -n "$(git -C "$base_dir" status --porcelain)" ]]; then
    log_warn "main 工作区存在未提交改动：git merge 可能失败（将继续尝试）"
  fi

  log_info "[3/4] 合并分支到 main: $branch"

  set +e
  git -C "$base_dir" merge --no-ff --no-edit "$branch" >/tmp/pevn-workspace-merge-${task_id_safe}.log 2>&1
  local rc=$?
  set -e

  if [[ $rc -eq 0 ]]; then
    log_info "[4/4] 发送事件 workspace.merged"
    emit_event "workspace.merged" "$task_id_safe" "{\"baseDir\":\"$base_dir\",\"branch\":\"$branch\",\"path\":\"$wt_path\"}"
    log_success "✅ merge 成功"
    return 0
  fi

  # 合并失败：如果没有进入 merge 状态，属于前置校验失败（例如本地改动会被覆盖）
  if ! git -C "$base_dir" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
    log_error "❌ merge 失败（未进入 merge 状态），详见 /tmp/pevn-workspace-merge-${task_id_safe}.log"
    return 1
  fi

  # 合并失败：判断是否冲突
  local conflicted
  conflicted=$(git -C "$base_dir" diff --name-only --diff-filter=U 2>/dev/null || true)
  if [[ -n "$conflicted" ]]; then
    log_warn "检测到 merge 冲突，执行 merge --abort"
    git -C "$base_dir" merge --abort >/dev/null 2>&1 || true
    emit_event "workspace.conflict" "$task_id_safe" "{\"baseDir\":\"$base_dir\",\"branch\":\"$branch\",\"conflicts\":\"$(echo "$conflicted" | tr '\n' ' ' | sed 's/  */ /g' | sed 's/ $//')\"}"
    log_error "❌ merge 冲突: $branch"
    return 2
  fi

  # 其他错误（已进入 merge 状态但无冲突文件）
  git -C "$base_dir" merge --abort >/dev/null 2>&1 || true
  log_error "❌ merge 失败（非冲突），详见 /tmp/pevn-workspace-merge-${task_id_safe}.log"
  return 1
}

cmd_cleanup() {
  local task_id="$1"
  local base_dir="$2"
  local task_id_safe branch wt_path

  task_id_safe=$(sanitize_id "$task_id")
  branch="agent/${task_id_safe}"
  wt_path="${base_dir}-agent-${task_id_safe}"

  worktree_exists "$base_dir" "$wt_path" || die "worktree 不存在: $wt_path"

  log_info "[1/3] 校验 worktree 干净: $wt_path"
  ensure_clean_worktree "$wt_path"

  log_info "[2/3] 移除 worktree"
  git -C "$base_dir" worktree remove "$wt_path" >/dev/null

  log_info "[3/3] 删除分支（如果存在）: $branch"
  if git -C "$base_dir" show-ref --verify --quiet "refs/heads/$branch"; then
    git -C "$base_dir" branch -D "$branch" >/dev/null
  fi
  git -C "$base_dir" worktree prune >/dev/null 2>&1 || true

  log_success "✅ cleanup 完成"
}

cmd_list() {
  local base_dir="$1"
  local prefix
  prefix="${base_dir}-agent-"

  log_info "活跃 agent worktree（prefix: $prefix）"
  local out
  out=$(git -C "$base_dir" worktree list --porcelain)

  local in=false wt="" br="" count=0
  flush() {
    if [[ "$in" == true && -n "$wt" ]]; then
      count=$((count + 1))
      echo "- $wt  ($br)"
    fi
  }
  while IFS= read -r line; do
    if [[ "$line" == worktree\ * ]]; then
      flush
      wt="${line#worktree }"
      br=""
      in=false
      [[ "$wt" == "$prefix"* ]] && in=true
    elif [[ "$line" == branch\ * ]]; then
      br="${line#branch }"
    fi
  done <<< "$out"
  flush

  if [[ $count -eq 0 ]]; then
    log_warn "未发现活跃 worktree"
  else
    log_success "✅ 共 $count 个"
  fi
}

parse_args() {
  CMD="${1:-}"
  shift || true

  if [[ -z "${CMD}" || "${CMD}" == "-h" || "${CMD}" == "--help" ]]; then
    usage
    exit 0
  fi

  TASK_ID=""
  BASE_DIR=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id)
        TASK_ID="${2:-}"; shift 2 ;;
      --base-dir)
        BASE_DIR="${2:-}"; shift 2 ;;
      -h|--help)
        usage; exit 0 ;;
      *)
        die "未知参数: $1" ;;
    esac
  done

  [[ -n "$BASE_DIR" ]] || die "缺少 --base-dir"
  BASE_DIR=$(resolve_base_dir "$BASE_DIR")

  if [[ "$CMD" != "list" ]]; then
    [[ -n "$TASK_ID" ]] || die "缺少 --task-id"
  fi
}

main() {
  require_cmd git
  require_cmd curl

  parse_args "$@"

  case "$CMD" in
    create)   cmd_create "$TASK_ID" "$BASE_DIR" ;;
    merge)    cmd_merge "$TASK_ID" "$BASE_DIR" ;;
    cleanup)  cmd_cleanup "$TASK_ID" "$BASE_DIR" ;;
    list)     cmd_list "$BASE_DIR" ;;
    *)        die "未知命令: $CMD" ;;
  esac
}

main "$@"
