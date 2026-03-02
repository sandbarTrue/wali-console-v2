#!/usr/bin/env bash
# coco-wrapper.sh — 带可靠回调的 Coco 启动器
# 用法: bash scripts/coco-wrapper.sh --task-id <id> --prompt-file <file> --project <dir> [--model gpt-5.2] [--timeout 15m] [--engine coco|claude-code|auto]
#
# 解决的问题: Coco 超时退出时回调代码不执行，导致任务完成无通知
# 方案: 用 trap EXIT 确保不管怎么退出都写 task-done 文件
#
# 安全围栏 (P0-4):
# - 禁止破坏性命令: git init / rm -rf .git / git remote remove
# - 执行前 git stash 保存现场
# - 执行前记录 .git/HEAD hash，执行后对比
#
# 多引擎支持 (B7):
# - --engine coco (默认): 使用 Coco CLI
# - --engine claude-code: 使用 Claude Code CLI
# - --engine auto: 自动选择可用引擎
#
# 自动降级 (B7):
# - 检测到模型超时后自动降级到 fallback 模型

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

TASK_ID=""
PROMPT_FILE=""
PROJECT_DIR=""
MODEL="gpt-5.2"
FALLBACK_MODEL="deepseek-v3.2"
TIMEOUT="15m"
ENGINE="coco"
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
  --fallback <name>    降级模型 (默认: deepseek-v3.2)
  --timeout <duration> 超时 (默认: 15m)
  --engine <name>      引擎: coco|claude-code|auto (默认: coco)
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
    --fallback)  FALLBACK_MODEL="$2"; shift 2 ;;
    --timeout)   TIMEOUT="$2"; shift 2 ;;
    --engine)    ENGINE="$2"; shift 2 ;;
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

extract_tokens_from_log() {
  local log_file="$1"
  [[ -f "$log_file" ]] || return 0
  command -v node >/dev/null 2>&1 || return 0

  LOG_FILE="$log_file" node <<'NODE'
const fs = require('fs');
const readline = require('readline');

function asNumber(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function pickMax(...vals) {
  const ns = vals.map(asNumber).filter(v => v != null);
  if (!ns.length) return null;
  return Math.max(...ns);
}

function findTokens(obj) {
  if (obj == null) return null;
  if (Array.isArray(obj)) {
    let best = null;
    for (const it of obj) best = pickMax(best, findTokens(it));
    return best;
  }
  if (typeof obj !== 'object') return null;

  // 常见字段
  let best = pickMax(
    obj.total_tokens,
    obj.totalTokens,
    obj.tokens,
    obj.total_token,
    obj.totalToken,
  );

  // usage: prompt/completion
  if (obj.usage && typeof obj.usage === 'object') {
    const u = obj.usage;
    const sumPC = pickMax(
      (asNumber(u.prompt_tokens) != null && asNumber(u.completion_tokens) != null)
        ? asNumber(u.prompt_tokens) + asNumber(u.completion_tokens)
        : null,
      u.total_tokens,
      u.totalTokens,
    );
    best = pickMax(best, sumPC);
  }

  // tokens: {input, output}
  if (obj.tokens && typeof obj.tokens === 'object' && !Array.isArray(obj.tokens)) {
    const t = obj.tokens;
    const sumIO = (asNumber(t.input) != null && asNumber(t.output) != null)
      ? asNumber(t.input) + asNumber(t.output)
      : null;
    best = pickMax(best, sumIO, t.total, t.total_tokens);
  }

  // 深搜
  for (const v of Object.values(obj)) {
    best = pickMax(best, findTokens(v));
  }

  return best;
}

async function main() {
  const file = process.env.LOG_FILE;
  const rs = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: rs, crlfDelay: Infinity });

  let last = null;
  for await (const line of rl) {
    const s = String(line || '').trim();
    if (!s || s[0] !== '{') continue;
    try {
      const obj = JSON.parse(s);
      const tok = findTokens(obj);
      if (tok != null && Number.isFinite(tok) && tok >= 0) last = tok;
    } catch {
      // ignore
    }
  }

  if (last == null) return;
  process.stdout.write(String(Math.floor(last)));
}

main().catch(() => {});
NODE
}

# === 安全围栏：保存 git 状态 ===
save_git_state() {
  local dir="$1"
  [[ -d "$dir/.git" ]] || return 0
  
  # 清理旧标记
  rm -f "$dir/.screen-normal-exit"
  
  # 记录 HEAD hash
  GIT_HEAD_BEFORE=$(cd "$dir" && git rev-parse HEAD 2>/dev/null || echo "")
  
  # Stash 未提交的更改
  if (cd "$dir" && git diff --quiet 2>/dev/null && git diff --cached --quiet 2>/dev/null); then
    log_info "工作区干净，无需 stash"
  else
    log_info "保存未提交的更改到 stash..."
    (cd "$dir" && git stash push -m "coco-auto-stash-$TASK_ID" 2>/dev/null) || log_warn "stash 失败（可能没有更改）"
  fi
}

restore_git_state() {
  local dir="$1"
  [[ -d "$dir/.git" ]] || return 0
  [[ -n "$GIT_HEAD_BEFORE" ]] || return 0
  
  local current_head
  current_head=$(cd "$dir" && git rev-parse HEAD 2>/dev/null || echo "")
  
  if [[ "$current_head" != "$GIT_HEAD_BEFORE" ]]; then
    log_warn "检测到 HEAD 变化: $GIT_HEAD_BEFORE → $current_head"
    # 不自动恢复，只记录警告（可能是 Coco 正常的 commit）
  fi
}

# === 安全围栏：禁止破坏性命令 ===
SAFETY_RULES="
⚠️ 安全规则（禁止执行）:
- 禁止执行: git init
- 禁止执行: rm -rf .git
- 禁止执行: git remote remove
- 禁止执行: git remote rm
- 禁止执行: git push --force
- 禁止执行: rm -rf / 
- 禁止执行: rm -rf /*
- 禁止删除 .git 目录下的任何文件
"

# === 核心: trap EXIT 确保回调必执行 ===
cleanup() {
  local exit_code=$?
  local end_time=$(date +%s)
  local duration=$((end_time - START_TIME))
  local status="done"
  [[ $exit_code -ne 0 ]] && status="failed"
  
  # 恢复 git 状态检查
  restore_git_state "$PROJECT_DIR"
  
  # 标记正常退出（供 screen-monitor 检查）
  if [[ $exit_code -eq 0 ]]; then
    touch "$PROJECT_DIR/.screen-normal-exit"
    log_info "标记正常退出: .screen-normal-exit"
  fi
  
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

  # === Token 预算记录（尽最大努力，不影响主流程退出）===
  local tokens=""
  tokens="$(extract_tokens_from_log "$LOG_FILE" 2>/dev/null || true)"
  if [[ -n "${tokens:-}" ]] && [[ "${tokens}" =~ ^[0-9]+$ ]]; then
    if [[ -x "${PROJECT_DIR}/scripts/budget-manager.sh" || -f "${PROJECT_DIR}/scripts/budget-manager.sh" ]]; then
      bash "${PROJECT_DIR}/scripts/budget-manager.sh" record \
        --task-id "$TASK_ID" \
        --tokens "$tokens" \
        --model "$MODEL" \
        --step "${COCO_STEP:-unknown}" \
        >/dev/null 2>&1 || log_warn "预算记录失败（已忽略）：task=$TASK_ID"
    else
      log_warn "未找到 budget-manager.sh，跳过预算记录"
    fi
  else
    log_warn "未能从日志提取 tokens，跳过预算记录: $LOG_FILE"
  fi

  # 通知机制：只写 task-done 文件，由 event-daemon 文件监听器统一处理通知
  # 不发 webhook（避免重复）、不发 Event Bus coco.completed（避免重复触发）
  # task-done 文件 → event-daemon processTaskDoneFile → sendWebhookCard（唯一通知路径）
}
trap cleanup EXIT

# === 执行 ===
log_info "启动 Coco 任务: $TASK_ID"
log_info "  模型: $MODEL | 超时: $TIMEOUT | 项目: $PROJECT_DIR"

# 安全围栏：保存 git 状态
save_git_state "$PROJECT_DIR"

cd "$PROJECT_DIR"

# 构造带安全规则的 prompt
PROMPT_CONTENT=$(cat "$PROMPT_FILE")
SAFE_PROMPT="${SAFETY_RULES}

---

${PROMPT_CONTENT}"

# 写入临时文件
SAFE_PROMPT_FILE="/tmp/coco-safe-prompt-${TASK_ID}.txt"
echo "$SAFE_PROMPT" > "$SAFE_PROMPT_FILE"

# === 引擎选择 ===
run_with_engine() {
  local engine="$1"
  local model="$2"
  
  case "$engine" in
    coco)
      if command -v /root/.local/bin/coco &> /dev/null; then
        /root/.local/bin/coco -c "model.name=${model}" --yolo -p --query-timeout "$TIMEOUT" "$SAFE_PROMPT"
      else
        log_error "Coco CLI 未安装"
        return 1
      fi
      ;;
    claude-code)
      if command -v claude &> /dev/null; then
        claude --model "$model" -p "$SAFE_PROMPT"
      else
        log_error "Claude Code CLI 未安装"
        return 1
      fi
      ;;
    auto)
      # 优先 Coco，降级到 Claude Code
      if command -v /root/.local/bin/coco &> /dev/null; then
        log_info "使用 Coco 引擎"
        /root/.local/bin/coco -c "model.name=${model}" --yolo -p --query-timeout "$TIMEOUT" "$SAFE_PROMPT"
      elif command -v claude &> /dev/null; then
        log_info "使用 Claude Code 引擎"
        claude --model "$model" -p "$SAFE_PROMPT"
      else
        log_error "没有可用的引擎"
        return 1
      fi
      ;;
    *)
      log_error "未知引擎: $engine"
      return 1
      ;;
  esac
}

# === 执行（带自动降级）===
EXECUTION_COUNT=0
MAX_EXECUTIONS=2  # 最多尝试 2 次（主模型 + 降级模型）

while [[ $EXECUTION_COUNT -lt $MAX_EXECUTIONS ]]; do
  CURRENT_MODEL="$MODEL"
  if [[ $EXECUTION_COUNT -eq 1 ]]; then
    log_warn "主模型超时，降级到: $FALLBACK_MODEL"
    CURRENT_MODEL="$FALLBACK_MODEL"
  fi
  
  log_info "执行引擎: $ENGINE | 模型: $CURRENT_MODEL"
  
  if run_with_engine "$ENGINE" "$CURRENT_MODEL" > "$LOG_FILE" 2>&1; then
    log_success "执行成功"
    break
  else
    EXIT_CODE=$?
    if [[ $EXECUTION_COUNT -eq 0 ]] && grep -q -i "timeout\|timed out" "$LOG_FILE" 2>/dev/null; then
      log_warn "检测到超时，尝试降级..."
      EXECUTION_COUNT=$((EXECUTION_COUNT + 1))
      continue
    fi
    # 非超时错误或已降级，直接退出
    break
  fi
done
