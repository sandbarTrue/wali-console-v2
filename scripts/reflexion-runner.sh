#!/usr/bin/env bash
# reflexion-runner.sh — 验证失败自动反思重试（Reflexion Runner）
#
# 主要流程：
#   verify 失败 → 生成反思 → checkpoint → 带反思上下文执行修复 → 再 verify

set -euo pipefail

# =====================
# 颜色 & 日志
# =====================
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() { echo -e "${BLUE}[INFO]${NC} $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*"; }

usage() {
  cat <<'EOF'
Reflexion Runner — 验证失败自动反思重试

用法:
  bash scripts/reflexion-runner.sh --task-id <id> --project <dir> [options]

必选参数:
  --task-id <id>        任务 ID
  --project <dir>       项目目录（包含 scripts/verify.sh 与 scripts/vault.sh）

可选参数:
  --max-retries <n>     最大重试轮数（默认 3）
  --engine <name>       修复引擎：coco | claude-code（默认 coco）
  --model <name>        模型名（默认 gpt-5.2）
  --dry-run             只输出执行计划，不调用 LLM/不执行修复
  -h, --help            显示帮助

输出:
  - 进度: /tmp/reflexion-<taskId>/progress.json
  - 每轮反思: <project>/vault/task-<taskId>/reflections/round-<n>.json
  - verify 日志: /tmp/reflexion-<taskId>/verify-round-<n>.log

示例:
  bash scripts/reflexion-runner.sh --task-id test-001 --project /root/.openclaw/workspace/wali-console --dry-run
EOF
}

die() {
  log_error "$*"
  exit 64
}

require_cmd() {
  local name="$1"
  command -v "$name" >/dev/null 2>&1 || die "缺少依赖命令: $name"
}

json_escape() {
  # 读取 stdin 并输出 JSON 字符串（含引号）
  python3 - <<'PY'
import json,sys
s=sys.stdin.read()
print(json.dumps(s, ensure_ascii=False))
PY
}

now_iso_utc() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

send_event() {
  local event_type="$1"
  local data_json="${2:-}"
  local task_id="$3"
  local daemon_url="$4"

  if ! command -v curl >/dev/null 2>&1; then
    log_warn "curl 不存在，跳过事件发送: $event_type"
    return 0
  fi

  local payload
  payload="$(
    TASK_ID="$task_id" EVENT_TYPE="$event_type" DATA_JSON="$data_json" python3 - <<'PY'
import json, os, time

task_id = os.environ.get('TASK_ID')
event_type = os.environ.get('EVENT_TYPE')
data_raw = os.environ.get('DATA_JSON', '').strip()

data = None
if data_raw:
  try:
    data = json.loads(data_raw)
  except Exception:
    data = {"value": data_raw}

out = {
  "type": event_type,
  "taskId": task_id,
  "data": data,
  "timestamp": int(time.time() * 1000),
}

print(json.dumps(out, ensure_ascii=False))
PY
  )"

  if ! curl -sS -X POST "$daemon_url/event" -H "Content-Type: application/json" -d "$payload" >/dev/null 2>&1; then
    log_warn "事件发送失败（忽略）: $event_type"
  fi
}

init_progress() {
  local progress_file="$1"
  local task_id="$2"
  local project_dir="$3"
  local max_retries="$4"
  local engine="$5"
  local model="$6"

  TASK_ID="$task_id" PROJECT_DIR="$project_dir" MAX_RETRIES="$max_retries" ENGINE="$engine" MODEL="$model" python3 - <<'PY'
import json, os
from datetime import datetime, timezone

def now():
  return datetime.now(timezone.utc).isoformat().replace('+00:00','Z')

out = {
  "taskId": os.environ.get('TASK_ID'),
  "project": os.environ.get('PROJECT_DIR'),
  "maxRetries": int(os.environ.get('MAX_RETRIES','3')),
  "engine": os.environ.get('ENGINE'),
  "model": os.environ.get('MODEL'),
  "startedAt": now(),
  "updatedAt": now(),
  "status": "started",
  "round": 0,
  "history": [],
}

print(json.dumps(out, ensure_ascii=False, indent=2))
PY
}

update_progress() {
  local progress_file="$1"
  local status="$2"
  local round="$3"
  local extra_json="${4:-}"

  PROGRESS_FILE="$progress_file" STATUS="$status" ROUND="$round" EXTRA_JSON="$extra_json" python3 - <<'PY'
import json, os
from datetime import datetime, timezone

path = os.environ['PROGRESS_FILE']
status = os.environ.get('STATUS')
round_s = os.environ.get('ROUND','0')
extra_raw = os.environ.get('EXTRA_JSON','').strip()

def now():
  return datetime.now(timezone.utc).isoformat().replace('+00:00','Z')

try:
  with open(path,'r',encoding='utf-8') as f:
    data = json.load(f)
except Exception:
  data = {}

data['updatedAt'] = now()
if status:
  data['status'] = status
try:
  data['round'] = int(round_s)
except Exception:
  data['round'] = round_s

if extra_raw:
  try:
    extra = json.loads(extra_raw)
  except Exception:
    extra = {"value": extra_raw}
  if isinstance(extra, dict):
    for k,v in extra.items():
      data[k] = v

with open(path,'w',encoding='utf-8') as f:
  json.dump(data, f, ensure_ascii=False, indent=2)
PY
}

append_progress_history() {
  local progress_file="$1"
  local item_json="$2"
  PROGRESS_FILE="$progress_file" ITEM_JSON="$item_json" python3 - <<'PY'
import json, os
path=os.environ['PROGRESS_FILE']
item_raw=os.environ.get('ITEM_JSON','')
try:
  item=json.loads(item_raw)
except Exception:
  item={"value": item_raw}

with open(path,'r',encoding='utf-8') as f:
  data=json.load(f)

hist=data.get('history')
if not isinstance(hist,list):
  hist=[]
hist.append(item)
data['history']=hist

with open(path,'w',encoding='utf-8') as f:
  json.dump(data, f, ensure_ascii=False, indent=2)
PY
}

get_task_description() {
  local task_id="$1"
  local project_dir="$2"

  # 优先：vault critical.json 里的 goal
  local critical_file="$project_dir/vault/task-$task_id/critical.json"
  if [[ -f "$critical_file" ]]; then
    python3 - <<PY 2>/dev/null || true
import json
with open(${critical_file@Q},'r',encoding='utf-8') as f:
  d=json.load(f)
goal=d.get('goal','')
print(goal if isinstance(goal,str) else '')
PY
    return 0
  fi

  # 次选：task-queue.json 的 name
  local queue_file="/root/.openclaw/workspace/task-queue.json"
  if [[ -f "$queue_file" ]]; then
    TASK_ID="$task_id" python3 - <<'PY' 2>/dev/null || true
import json, os
task_id=os.environ.get('TASK_ID')
with open('/root/.openclaw/workspace/task-queue.json','r',encoding='utf-8') as f:
  data=json.load(f)
task=next((t for t in data.get('tasks',[]) if t.get('id')==task_id), None)
print((task or {}).get('name','') or '')
PY
    return 0
  fi

  echo ""
}

read_previous_reflections() {
  local reflections_dir="$1"
  if [[ ! -d "$reflections_dir" ]]; then
    echo "[]"
    return 0
  fi

  REFLECTIONS_DIR="$reflections_dir" python3 - <<'PY'
import json, os, glob
root=os.environ['REFLECTIONS_DIR']
files=sorted(glob.glob(os.path.join(root,'*.json')))
out=[]
for fp in files:
  try:
    with open(fp,'r',encoding='utf-8') as f:
      out.append(json.load(f))
  except Exception:
    continue
print(json.dumps(out, ensure_ascii=False, indent=2))
PY
}

build_relevant_code_snippets() {
  local project_dir="$1"
  local out=""
  if command -v git >/dev/null 2>&1 && [[ -d "$project_dir/.git" ]]; then
    out+=$'## git status\n'
    out+="$(cd "$project_dir" && git status --porcelain 2>/dev/null || true)"
    out+=$'\n\n## git diff (HEAD)\n'
    out+="$(cd "$project_dir" && git diff 2>/dev/null || true)"
  fi
  printf '%s' "$out"
}

summarize_verify_output() {
  local verify_log="$1"
  local result_json="$2"

  VERIFY_LOG="$verify_log" RESULT_JSON="$result_json" python3 - <<'PY'
import json, os

log_path=os.environ.get('VERIFY_LOG','')
result_path=os.environ.get('RESULT_JSON','')

tail=''
try:
  with open(log_path,'r',encoding='utf-8',errors='replace') as f:
    lines=f.read().splitlines()
  tail='\n'.join(lines[-60:])
except Exception:
  tail=''

extra=[]
try:
  with open(result_path,'r',encoding='utf-8') as f:
    r=json.load(f)
  if isinstance(r, dict):
    if r.get('error'):
      extra.append('error: '+str(r.get('error')))
    checks=r.get('checks')
    if isinstance(checks, list):
      fails=[c for c in checks if isinstance(c, dict) and c.get('pass') is False]
      if fails:
        names=[(c.get('name') or 'unnamed') for c in fails[:5]]
        extra.append('failed_checks: '+', '.join(names))
except Exception:
  pass

out = tail
if extra:
  out = (out + '\n\n' if out else '') + '\n'.join(extra)

print(out)
PY
}

run_llm() {
  local engine="$1"
  local model="$2"
  local prompt_file="$3"
  local workdir="$4"
  local out_file="$5"

  local cmd=()
  if [[ "$engine" == "coco" ]]; then
    cmd=(coco -c "model.name=$model" --yolo -p "$(cat "$prompt_file")")
  elif [[ "$engine" == "claude-code" ]]; then
    cmd=(claude-code --model "$model" --prompt "$(cat "$prompt_file")")
  else
    die "未知引擎: $engine"
  fi

  (cd "$workdir" && "${cmd[@]}") >"$out_file" 2>&1
}

extract_reflection_fields() {
  local raw_file="$1"
  RAW_FILE="$raw_file" python3 - <<'PY'
import json, os, re

raw_path=os.environ.get('RAW_FILE')
txt=''
try:
  with open(raw_path,'r',encoding='utf-8',errors='replace') as f:
    txt=f.read().strip()
except Exception:
  txt=''

def try_parse(s):
  s=s.strip()
  # 去掉 fenced code
  if s.startswith('```'):
    s=re.sub(r'^```[a-zA-Z0-9_-]*\n','',s)
    s=re.sub(r'\n```\s*$','',s)
    s=s.strip()
  # 尝试直接解析
  try:
    return json.loads(s)
  except Exception:
    pass
  # 尝试截取第一个 JSON 对象
  i=s.find('{')
  j=s.rfind('}')
  if i!=-1 and j!=-1 and j>i:
    try:
      return json.loads(s[i:j+1])
    except Exception:
      pass
  return None

obj=try_parse(txt)
analysis=''
fix_plan=''
if isinstance(obj, dict):
  analysis=str(obj.get('analysis','') or '')
  fix_plan=str(obj.get('fix_plan','') or obj.get('fixPlan','') or '')
else:
  # fallback：把原文塞进 analysis
  analysis=txt
  fix_plan=''

print(json.dumps({"analysis": analysis, "fix_plan": fix_plan}, ensure_ascii=False))
PY
}

write_reflection_json() {
  local file_path="$1"
  local round="$2"
  local verify_output="$3"
  local analysis="$4"
  local fix_plan="$5"
  local status="$6"

  FILE_PATH="$file_path" ROUND="$round" VERIFY_OUTPUT="$verify_output" ANALYSIS="$analysis" FIX_PLAN="$fix_plan" STATUS="$status" python3 - <<'PY'
import json, os
from datetime import datetime, timezone

def now():
  return datetime.now(timezone.utc).isoformat().replace('+00:00','Z')

out = {
  "round": int(os.environ.get('ROUND','0')),
  "timestamp": now(),
  "verify_output": os.environ.get('VERIFY_OUTPUT',''),
  "analysis": os.environ.get('ANALYSIS',''),
  "fix_plan": os.environ.get('FIX_PLAN',''),
  "status": os.environ.get('STATUS','pending'),
}

path=os.environ['FILE_PATH']
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path,'w',encoding='utf-8') as f:
  json.dump(out, f, ensure_ascii=False, indent=2)
PY
}

print_reflection_history() {
  local reflections_dir="$1"
  if [[ ! -d "$reflections_dir" ]]; then
    return 0
  fi
  log_info "反思历史（vault/task-*/reflections/*.json）:"
  ls -1 "$reflections_dir"/*.json 2>/dev/null || true
}

main() {
  local TASK_ID=""
  local PROJECT_DIR=""
  local MAX_RETRIES=3
  local ENGINE="coco"
  local MODEL="gpt-5.2"
  local DRY_RUN=false
  local DAEMON_URL="http://127.0.0.1:3850"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id)
        TASK_ID="${2:-}"; shift 2 ;;
      --project)
        PROJECT_DIR="${2:-}"; shift 2 ;;
      --max-retries)
        MAX_RETRIES="${2:-}"; shift 2 ;;
      --engine)
        ENGINE="${2:-}"; shift 2 ;;
      --model)
        MODEL="${2:-}"; shift 2 ;;
      --dry-run)
        DRY_RUN=true; shift 1 ;;
      -h|--help)
        usage; exit 0 ;;
      *)
        die "未知参数: $1（使用 --help 查看帮助）" ;;
    esac
  done

  [[ -n "$TASK_ID" ]] || die "缺少参数: --task-id"
  [[ -n "$PROJECT_DIR" ]] || die "缺少参数: --project"
  [[ -d "$PROJECT_DIR" ]] || die "目录不存在: $PROJECT_DIR"
  [[ "$MAX_RETRIES" =~ ^[0-9]+$ ]] || die "--max-retries 必须是整数"
  if [[ "$ENGINE" != "coco" && "$ENGINE" != "claude-code" ]]; then
    die "--engine 只能是 coco 或 claude-code"
  fi

  require_cmd python3

  local VERIFY_SH="$PROJECT_DIR/scripts/verify.sh"
  local VAULT_SH="$PROJECT_DIR/scripts/vault.sh"
  [[ -f "$VERIFY_SH" ]] || die "未找到: $VERIFY_SH"
  [[ -f "$VAULT_SH" ]] || die "未找到: $VAULT_SH"

  local TMP_DIR="/tmp/reflexion-$TASK_ID"
  mkdir -p "$TMP_DIR"
  local PROGRESS_FILE="$TMP_DIR/progress.json"

  local REFLECTIONS_DIR="$PROJECT_DIR/vault/task-$TASK_ID/reflections"
  if [[ "$DRY_RUN" != true ]]; then
    mkdir -p "$REFLECTIONS_DIR"
  fi

  init_progress "$PROGRESS_FILE" "$TASK_ID" "$PROJECT_DIR" "$MAX_RETRIES" "$ENGINE" "$MODEL" >"$PROGRESS_FILE"
  if [[ "$DRY_RUN" != true ]]; then
    send_event "reflexion.started" "{\"maxRetries\":$MAX_RETRIES}" "$TASK_ID" "$DAEMON_URL"
  fi

  log_info "Reflexion Runner 启动"
  log_info "  task-id: $TASK_ID"
  log_info "  project: $PROJECT_DIR"
  log_info "  max-retries: $MAX_RETRIES"
  log_info "  engine/model: $ENGINE / $MODEL"
  log_info "  progress: $PROGRESS_FILE"
  log_info "  reflections: $REFLECTIONS_DIR"

  local task_desc
  task_desc="$(get_task_description "$TASK_ID" "$PROJECT_DIR" | head -n 1 | tr -d '\r')"
  if [[ -z "$task_desc" ]]; then
    task_desc="$TASK_ID"
  fi

  local round
  for ((round=1; round<=MAX_RETRIES; round++)); do
    if [[ "$DRY_RUN" != true ]]; then
      send_event "reflexion.round" "{\"round\":$round,\"maxRetries\":$MAX_RETRIES}" "$TASK_ID" "$DAEMON_URL"
    fi
    update_progress "$PROGRESS_FILE" "round_started" "$round" "{\"roundStartedAt\":\"$(now_iso_utc)\"}"
    log_info "第 $round 轮：开始 verify"

    local verify_log="$TMP_DIR/verify-round-$round.log"

    if [[ "$DRY_RUN" == true ]]; then
      log_info "[DRY-RUN] 将执行: bash ${VERIFY_SH@Q} ${TASK_ID@Q}"
      log_info "[DRY-RUN] 若失败，将生成反思并执行修复，然后重试 verify"
      update_progress "$PROGRESS_FILE" "dry_run_planned" "$round" "{\"planned\":true}"
      continue
    fi

    set +e
    local verify_out
    verify_out="$(bash "$VERIFY_SH" "$TASK_ID" 2>&1)"
    local verify_code=$?
    set -e

    printf '%s\n' "$verify_out" >"$verify_log"

    local result_json="/tmp/verify-results/$TASK_ID/result.json"
    local verify_summary
    verify_summary="$(summarize_verify_output "$verify_log" "$result_json")"

    if [[ "$verify_code" == "0" ]]; then
      log_success "✅ verify 通过（round=$round）"
      update_progress "$PROGRESS_FILE" "success" "$round" "{\"verify\":{\"exitCode\":0,\"log\":$(printf '%s' "$verify_log" | json_escape)}}"
      if [[ "$DRY_RUN" != true ]]; then
        send_event "reflexion.success" "{\"round\":$round}" "$TASK_ID" "$DAEMON_URL"
      fi
      exit 0
    fi

    log_warn "❌ verify 失败（round=$round, exit=$verify_code）"
    local hist_item_json
    hist_item_json="$(ROUND="$round" VERIFY_CODE="$verify_code" VERIFY_LOG="$verify_log" TS="$(now_iso_utc)" python3 - <<'PY'
import json, os
out={
  'round': int(os.environ.get('ROUND','0')),
  'verify': {'exitCode': int(os.environ.get('VERIFY_CODE','1')), 'log': os.environ.get('VERIFY_LOG')},
  'timestamp': os.environ.get('TS'),
}
print(json.dumps(out, ensure_ascii=False))
PY
    )"
    append_progress_history "$PROGRESS_FILE" "$hist_item_json"

    update_progress "$PROGRESS_FILE" "verify_failed" "$round" "{}"

    # 生成反思
    log_info "开始生成反思（round=$round）"
    update_progress "$PROGRESS_FILE" "reflecting" "$round" "{}"

    local previous_reflections
    previous_reflections="$(read_previous_reflections "$REFLECTIONS_DIR")"
    local relevant_code
    relevant_code="$(build_relevant_code_snippets "$PROJECT_DIR")"

    local prompt_file
    prompt_file="$(mktemp)"
    cat >"$prompt_file" <<EOF
你是一个代码审查专家。以下是一个编码任务的验证失败信息。

任务: ${task_desc}
验证输出: 
${verify_summary}

之前的反思历史:
${previous_reflections}

相关代码:
${relevant_code}

请分析：
1. 失败的根本原因是什么？
2. 具体需要修改哪些文件的哪些部分？
3. 修复方案（给出具体代码修改建议）

要求：请用严格 JSON 输出，字段为 {"analysis":"...","fix_plan":"..."}，不要输出其它文本。
EOF

    local reflection_raw="$TMP_DIR/reflection-round-$round.raw.txt"
    if [[ "$DRY_RUN" == true ]]; then
      log_info "[DRY-RUN] 将调用 LLM 生成反思（engine=$ENGINE model=$MODEL）"
    else
      if ! command -v "$ENGINE" >/dev/null 2>&1; then
        die "找不到引擎命令: $ENGINE"
      fi
      run_llm "$ENGINE" "$MODEL" "$prompt_file" "$PROJECT_DIR" "$reflection_raw"
    fi

    rm -f "$prompt_file"

    local fields
    fields="$(extract_reflection_fields "$reflection_raw")"
    local analysis
    analysis="$(printf '%s' "$fields" | python3 -c "import sys,json; print(json.load(sys.stdin).get('analysis',''))")"
    local fix_plan
    fix_plan="$(printf '%s' "$fields" | python3 -c "import sys,json; print(json.load(sys.stdin).get('fix_plan',''))")"

    local reflection_file="$REFLECTIONS_DIR/round-$round.json"
    write_reflection_json "$reflection_file" "$round" "$verify_summary" "$analysis" "$fix_plan" "pending"

    log_success "反思已写入: $reflection_file"
    update_progress "$PROGRESS_FILE" "reflection_written" "$round" "{\"reflectionFile\":$(printf '%s' "$reflection_file" | json_escape)}"

    # vault checkpoint
    local checkpoint_payload
    checkpoint_payload="$(
      TASK_ID="$TASK_ID" ROUND="$round" REFLECTION_FILE="$reflection_file" VERIFY_LOG="$verify_log" python3 - <<'PY'
import json, os
out={
  "round": int(os.environ.get('ROUND','0')),
  "reflection_file": os.environ.get('REFLECTION_FILE'),
  "verify_log": os.environ.get('VERIFY_LOG'),
  "status": "pending",
}
print(json.dumps(out, ensure_ascii=False))
PY
    )"
    bash "$VAULT_SH" checkpoint "$TASK_ID" "reflexion-round-$round" "$checkpoint_payload" || log_warn "vault checkpoint 失败（忽略）"

    # 刷新 reflections（包含本轮）
    previous_reflections="$(read_previous_reflections "$REFLECTIONS_DIR")"

    # 如果已经到最后一轮：生成完反思后直接 exhausted（不再执行修复）
    if [[ "$round" -ge "$MAX_RETRIES" ]]; then
      log_error "重试次数用尽（max-retries=$MAX_RETRIES）"
      if [[ "$DRY_RUN" != true ]]; then
        send_event "reflexion.exhausted" "{\"maxRetries\":$MAX_RETRIES,\"lastRound\":$round}" "$TASK_ID" "$DAEMON_URL"
      fi
      update_progress "$PROGRESS_FILE" "exhausted" "$round" "{\"exhaustedAt\":\"$(now_iso_utc)\"}"
      print_reflection_history "$REFLECTIONS_DIR"
      exit 1
    fi

    # 执行修复（带上所有反思历史）
    log_info "开始执行修复（round=$round）"
    update_progress "$PROGRESS_FILE" "fixing" "$round" "{}"

    local fix_prompt_file
    fix_prompt_file="$(mktemp)"

    cat >"$fix_prompt_file" <<EOF
你是一个资深工程师。请根据“验证输出”和“反思历史”，直接在本地项目中修改代码以修复问题。

项目目录: $PROJECT_DIR
任务 ID: $TASK_ID
任务: ${task_desc}

验证输出（摘要）:
${verify_summary}

反思历史（JSON 数组）:
${previous_reflections}

要求：
1) 只修改项目目录内的文件。
2) 修改后让 verify 通过：bash scripts/verify.sh $TASK_ID
3) 只输出你做了什么（简短），不要输出无关解释。
EOF

    local fix_raw="$TMP_DIR/fix-round-$round.raw.txt"
    set +e
    run_llm "$ENGINE" "$MODEL" "$fix_prompt_file" "$PROJECT_DIR" "$fix_raw"
    local fix_code=$?
    set -e
    rm -f "$fix_prompt_file"

    update_progress "$PROGRESS_FILE" "fix_done" "$round" "{\"fix\":{\"exitCode\":$fix_code,\"log\":$(printf '%s' "$fix_raw" | json_escape)}}"
    log_info "修复命令已执行（exit=$fix_code），进入下一轮 verify"
  done

  if [[ "$DRY_RUN" == true ]]; then
    log_success "Dry-run 完成：已输出每轮计划步骤（未实际调用 LLM/未执行修复/未运行 verify）"
    exit 0
  fi

  # 理论上不会走到这里
  die "未知状态：循环结束但未返回"
}

main "$@"
