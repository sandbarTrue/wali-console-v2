#!/usr/bin/env bash
# context-guard.sh — 3 层上下文保护（Vault + Plan + Event Bus）
#
# 用法:
#   bash scripts/context-guard.sh save --task-id <id> --project <dir> [--step <stepId>]
#   bash scripts/context-guard.sh restore --task-id <id> --project <dir>
#   bash scripts/context-guard.sh replay --task-id <id> [--from-event <eventId>]
#   bash scripts/context-guard.sh status --task-id <id> --project <dir>
#   bash scripts/context-guard.sh hook

set -euo pipefail

# =====================
# 颜色 & 日志
# =====================
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 64; }

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
  cat <<'EOF'
context-guard.sh — 3 层上下文保护（Vault + Plan + Event Bus）

用法:
  bash scripts/context-guard.sh save --task-id <id> --project <dir> [--step <stepId>]
  bash scripts/context-guard.sh restore --task-id <id> --project <dir>
  bash scripts/context-guard.sh replay --task-id <id> [--from-event <eventId>]
  bash scripts/context-guard.sh status --task-id <id> --project <dir>
  bash scripts/context-guard.sh hook

说明:
  - L1 Vault:   scripts/vault.sh checkpoint
  - L2 Plan:    <project>/plans/<taskId>/progress.json
  - L3 Events:  <repo>/server/events.log（JSON Lines）

参数:
  --task-id <id>       任务 ID
  --project <dir>      项目目录（包含 scripts/vault.sh）
  --step <stepId>      当前步骤 ID（save 时可选；用于更新 progress + checkpoint）
  --from-event <id>    回放起点（replay 可选）：
                       - 1-based 行号（整数），或
                       - timestamp(ms)（>= 10^12 的整数）
  -h, --help           显示帮助

环境变量:
  CONTEXT_GUARD_DAEMON_URL  Event Daemon 地址（默认 http://127.0.0.1:3850）

示例:
  bash scripts/context-guard.sh save --task-id demo-001 --project "$PWD" --step step-1
  bash scripts/context-guard.sh status --task-id demo-001 --project "$PWD"
  bash scripts/context-guard.sh restore --task-id demo-001 --project "$PWD"
  bash scripts/context-guard.sh replay --task-id demo-001 --from-event 10
EOF
}

require_cmd() {
  local name="$1"
  command -v "$name" >/dev/null 2>&1 || die "缺少依赖命令: $name"
}

normalize_step_file() {
  local step_id="$1"
  local base="${step_id%.json}"
  if [[ "$base" == step-* ]]; then
    echo "$base.json"
  else
    echo "step-$base.json"
  fi
}

sha256_of_file() {
  local file="$1"
  [[ -f "$file" ]] || die "文件不存在: $file"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
    return 0
  fi
  python3 - <<PY
import hashlib
p=${file@Q}
path=eval(p)
h=hashlib.sha256()
with open(path,'rb') as f:
  for chunk in iter(lambda: f.read(1024*1024), b''):
    h.update(chunk)
print(h.hexdigest())
PY
}

progress_file_for() {
  local project_dir="$1"
  local task_id="$2"
  echo "$project_dir/plans/$task_id/progress.json"
}

events_log_path() {
  echo "$REPO_ROOT/server/events.log"
}

send_bus_event() {
  local event_type="$1"
  local task_id="$2"
  local data_json="${3:-}"
  local daemon_url="${CONTEXT_GUARD_DAEMON_URL:-http://127.0.0.1:3850}"

  if ! command -v curl >/dev/null 2>&1; then
    log_warn "curl 不存在，跳过事件发送: $event_type"
    return 0
  fi

  local payload
  payload="$(
    TASK_ID="$task_id" EVENT_TYPE="$event_type" DATA_JSON="$data_json" python3 - <<'PY'
import json, os, time

task_id = os.environ.get('TASK_ID', '')
event_type = os.environ.get('EVENT_TYPE', '')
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

build_updated_progress_json() {
  local progress_file="$1"
  local task_id="$2"
  local project_dir="$3"
  local step_id="${4:-}"

  PROGRESS_FILE="$progress_file" TASK_ID="$task_id" PROJECT_DIR="$project_dir" STEP_ID="$step_id" python3 - <<'PY'
import json, os, re, time

progress_file = os.environ.get('PROGRESS_FILE', '')
task_id = os.environ.get('TASK_ID', '')
project_dir = os.environ.get('PROJECT_DIR', '')
step_id = (os.environ.get('STEP_ID', '') or '').strip()

def load_json(path):
  if not path or not os.path.exists(path):
    return {}
  try:
    with open(path, 'r', encoding='utf-8') as f:
      return json.load(f) or {}
  except Exception:
    return {}

def infer_next_step(s):
  s = (s or '').strip()
  m = re.match(r'^(?:step-)?(\d+)$', s)
  if m:
    return f"step-{int(m.group(1))+1}"
  m = re.match(r'^(step-)(\d+)$', s)
  if m:
    return f"{m.group(1)}{int(m.group(2))+1}"
  m = re.match(r'^S(\d+)$', s, re.IGNORECASE)
  if m:
    return f"S{int(m.group(1))+1}"
  return ""

data = load_json(progress_file)

completed = data.get('completedSteps')
if not isinstance(completed, list):
  completed = []
completed = [str(x) for x in completed if isinstance(x, (str, int, float)) and str(x).strip()]

current = data.get('currentStep')
if not isinstance(current, str):
  current = ''
current = current.strip()

next_step = data.get('nextStep')
if not isinstance(next_step, str):
  next_step = ''
next_step = next_step.strip()

if step_id:
  current = step_id
  if step_id not in completed:
    completed.append(step_id)
  next_step = infer_next_step(step_id)

out = dict(data)
out['taskId'] = task_id
out['project'] = project_dir
out['currentStep'] = current
out['completedSteps'] = completed
out['nextStep'] = next_step
out['updatedAt'] = int(time.time() * 1000)

print(json.dumps(out, ensure_ascii=False))
PY
}

write_json_pretty() {
  local file="$1"
  local json_in="$2"
  mkdir -p "$(dirname "$file")"
  local tmp
  tmp="$(mktemp)"
  printf '%s' "$json_in" | python3 -c 'import json,sys; data=json.load(sys.stdin); print(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True))' >"$tmp"
  mv "$tmp" "$file"
}

git_diff_stat() {
  local project_dir="$1"
  if ! command -v git >/dev/null 2>&1; then
    echo ""
    return 0
  fi
  if ! git -C "$project_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo ""
    return 0
  fi
  git -C "$project_dir" diff --stat 2>/dev/null || true
}

git_changed_files_json() {
  local project_dir="$1"
  if ! command -v git >/dev/null 2>&1; then
    echo '[]'
    return 0
  fi
  if ! git -C "$project_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo '[]'
    return 0
  fi
  local names
  names="$(git -C "$project_dir" diff --name-only 2>/dev/null || true)"
  NAMES="$names" python3 - <<'PY'
import json, os
raw = os.environ.get('NAMES','')
arr = [x.strip() for x in raw.splitlines() if x.strip()]
print(json.dumps(arr, ensure_ascii=False))
PY
}

cmd_save() {
  local task_id="$1"
  local project_dir="$2"
  local step_id="${3:-}"

  [[ -d "$project_dir" ]] || die "目录不存在: $project_dir"
  local vault_sh="$project_dir/scripts/vault.sh"
  [[ -f "$vault_sh" ]] || die "未找到: $vault_sh"
  require_cmd python3

  local progress_file
  progress_file="$(progress_file_for "$project_dir" "$task_id")"
  local progress_json
  progress_json="$(build_updated_progress_json "$progress_file" "$task_id" "$project_dir" "$step_id")"

  log_info "[1/3] L1 Vault checkpoint..."
  local diff_stat
  diff_stat="$(git_diff_stat "$project_dir")"
  local changed_files_json
  changed_files_json="$(git_changed_files_json "$project_dir")"

  local checkpoint_payload
  checkpoint_payload="$(
    TASK_ID="$task_id" STEP_ID="$step_id" PROJECT_DIR="$project_dir" DIFF_STAT="$diff_stat" CHANGED_FILES_JSON="$changed_files_json" PROGRESS_JSON="$progress_json" python3 - <<'PY'
import json, os, time

def safe_json(s, default):
  try:
    return json.loads(s)
  except Exception:
    return default

out = {
  "taskId": os.environ.get('TASK_ID',''),
  "stepId": os.environ.get('STEP_ID',''),
  "project": os.environ.get('PROJECT_DIR',''),
  "timestamp": int(time.time() * 1000),
  "git": {
    "diffStat": os.environ.get('DIFF_STAT',''),
    "changedFiles": safe_json(os.environ.get('CHANGED_FILES_JSON','[]'), []),
  },
  "planProgress": safe_json(os.environ.get('PROGRESS_JSON','{}'), {}),
}
print(json.dumps(out, ensure_ascii=False))
PY
  )"

  local step_for_checkpoint
  step_for_checkpoint="${step_id:-snapshot}"
  bash "$vault_sh" checkpoint "$task_id" "$step_for_checkpoint" "$checkpoint_payload"

  local cp_file
  cp_file="$project_dir/vault/task-$task_id/checkpoints/$(normalize_step_file "$step_for_checkpoint")"
  local checkpoint_hash
  checkpoint_hash="$(sha256_of_file "$cp_file")"
  log_success "✅ L1 Vault 已保存: $(basename "$cp_file") ($checkpoint_hash)"

  log_info "[2/3] L2 Plan progress.json..."
  write_json_pretty "$progress_file" "$progress_json"
  log_success "✅ L2 Plan 已更新: $progress_file"

  log_info "[3/3] L3 Event context.saved..."
  local event_data
  event_data="$(
    TASK_ID="$task_id" STEP_ID="$step_for_checkpoint" HASH="$checkpoint_hash" python3 - <<'PY'
import json, os
out = {
  "taskId": os.environ.get('TASK_ID',''),
  "stepId": os.environ.get('STEP_ID',''),
  "checkpoint_hash": os.environ.get('HASH',''),
}
print(json.dumps(out, ensure_ascii=False))
PY
  )"
  send_bus_event "context.saved" "$task_id" "$event_data"
  log_success "✅ L3 Event 已发送: context.saved"
}

cmd_restore() {
  local task_id="$1"
  local project_dir="$2"

  [[ -d "$project_dir" ]] || die "目录不存在: $project_dir"
  local vault_sh="$project_dir/scripts/vault.sh"
  [[ -f "$vault_sh" ]] || die "未找到: $vault_sh"
  require_cmd python3

  local progress_file
  progress_file="$(progress_file_for "$project_dir" "$task_id")"
  local progress_json=""
  if [[ -f "$progress_file" ]]; then
    progress_json="$(cat "$progress_file")"
  fi

  local target_step
  target_step="$(
    PROGRESS_JSON="$progress_json" python3 - <<'PY'
import json, os
raw = os.environ.get('PROGRESS_JSON','').strip()
step = ''
if raw:
  try:
    data = json.loads(raw)
    cur = data.get('currentStep')
    if isinstance(cur, str):
      step = cur.strip()
    if not step:
      cs = data.get('completedSteps')
      if isinstance(cs, list) and cs:
        step = str(cs[-1]).strip()
  except Exception:
    step = ''
print(step)
PY
  )"

  local vault_json
  vault_json="$(bash "$vault_sh" restore "$task_id")"

  local chosen_json
  chosen_json="$(
    VAULT_JSON="$vault_json" TARGET_STEP="$target_step" python3 - <<'PY'
import json, os

vault = json.loads(os.environ.get('VAULT_JSON','{}'))
target = (os.environ.get('TARGET_STEP','') or '').strip()

def norm_step_name(s):
  s = (s or '').strip()
  if not s:
    return ''
  if s.startswith('step-'):
    return s
  return 'step-' + s

target_n = norm_step_name(target)
checkpoints = vault.get('checkpoints') or []
chosen = None

if target_n:
  for cp in checkpoints:
    if isinstance(cp, dict) and cp.get('step') == target_n:
      chosen = cp
      break

if chosen is None and checkpoints:
  chosen = checkpoints[-1]

out = {
  'targetStep': target_n or (chosen.get('step') if isinstance(chosen, dict) else ''),
  'chosen': chosen,
}
print(json.dumps(out, ensure_ascii=False))
PY
  )"

  local chosen_step
  chosen_step="$(
    CHOSEN_JSON="$chosen_json" python3 - <<'PY'
import json, os
data = json.loads(os.environ.get('CHOSEN_JSON','{}'))
cp = data.get('chosen') or {}
print((cp.get('step') or '').strip() if isinstance(cp, dict) else '')
PY
  )"

  local checkpoint_file
  checkpoint_file="$(
    CHOSEN_JSON="$chosen_json" PROJECT_DIR="$project_dir" python3 - <<'PY'
import json, os
data = json.loads(os.environ.get('CHOSEN_JSON','{}'))
cp = data.get('chosen') or {}
proj = os.environ.get('PROJECT_DIR','')
f = ''
if isinstance(cp, dict):
  rel = cp.get('file')
  if isinstance(rel, str) and rel.strip():
    f = os.path.join(proj, rel)
print(f)
PY
  )"

  local checkpoint_hash=""
  if [[ -n "$checkpoint_file" && -f "$checkpoint_file" ]]; then
    checkpoint_hash="$(sha256_of_file "$checkpoint_file")"
  fi

  local events_log
  events_log="$(events_log_path)"
  local replay_json
  replay_json="$(
    EVENTS_LOG="$events_log" TASK_ID="$task_id" STEP_ID="$chosen_step" CHECKPOINT_HASH="$checkpoint_hash" python3 - <<'PY'
import json, os

events_log = os.environ.get('EVENTS_LOG','')
task_id = os.environ.get('TASK_ID','')
step_id = (os.environ.get('STEP_ID','') or '').strip()
cp_hash = (os.environ.get('CHECKPOINT_HASH','') or '').strip()

def is_match_task(ev):
  if not isinstance(ev, dict):
    return False
  tid = ev.get('taskId') or ev.get('task_id')
  return str(tid or '') == str(task_id)

def find_anchor_index(events):
  anchor = None
  for i, ev in enumerate(events, start=1):
    if not is_match_task(ev):
      continue
    if ev.get('type') != 'context.saved':
      continue
    data = ev.get('data') if isinstance(ev.get('data'), dict) else {}
    if cp_hash:
      h = data.get('checkpoint_hash') or data.get('checkpointHash')
      if str(h or '') == cp_hash:
        anchor = i
    elif step_id:
      sid = data.get('stepId')
      if str(sid or '') == step_id:
        anchor = i
  return anchor

events = []
if events_log and os.path.exists(events_log):
  with open(events_log, 'r', encoding='utf-8') as f:
    for line in f:
      line = line.strip()
      if not line:
        continue
      try:
        events.append(json.loads(line))
      except Exception:
        continue

anchor = find_anchor_index(events)
from_id = (anchor + 1) if anchor else 1

replayed = []
for i, ev in enumerate(events, start=1):
  if i < from_id:
    continue
  if is_match_task(ev):
    replayed.append(ev)

out = {
  'eventsLog': events_log,
  'fromEventId': from_id,
  'anchorEventId': anchor,
  'replayedCount': len(replayed),
  'events': replayed,
}
print(json.dumps(out, ensure_ascii=False))
PY
  )"

  local summary
  summary="$(
    TASK_ID="$task_id" PROJECT_DIR="$project_dir" PROGRESS_JSON="$progress_json" VAULT_JSON="$vault_json" CHOSEN_JSON="$chosen_json" CHECKPOINT_HASH="$checkpoint_hash" REPLAY_JSON="$replay_json" python3 - <<'PY'
import json, os, time

task_id = os.environ.get('TASK_ID','')
project_dir = os.environ.get('PROJECT_DIR','')
progress_raw = os.environ.get('PROGRESS_JSON','').strip()
vault = json.loads(os.environ.get('VAULT_JSON','{}'))
chosen = json.loads(os.environ.get('CHOSEN_JSON','{}'))
checkpoint_hash = os.environ.get('CHECKPOINT_HASH','')
replay = json.loads(os.environ.get('REPLAY_JSON','{}'))

progress = None
if progress_raw:
  try:
    progress = json.loads(progress_raw)
  except Exception:
    progress = None

out = {
  'taskId': task_id,
  'project': project_dir,
  'restoredAt': int(time.time() * 1000),
  'planProgress': progress,
  'vault': {
    'critical': vault.get('critical'),
    'decisions': vault.get('decisions'),
    'constraints': vault.get('constraints'),
    'targetStep': chosen.get('targetStep'),
    'checkpoint': (chosen.get('chosen') or None),
    'checkpoint_hash': checkpoint_hash,
  },
  'replay': replay,
}

print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
PY
  )"

  printf '%s\n' "$summary"

  # 如果没有任何有效数据（vault 为空 + progress 为空），返回非零退出码
  local has_data
  has_data="$(
    SUMMARY="$summary" python3 -c "
import json, os
s = json.loads(os.environ.get('SUMMARY','{}'))
v = s.get('vault') or {}
has = bool(v.get('checkpoint') or v.get('critical') or v.get('decisions') or s.get('planProgress'))
print('1' if has else '0')
"
  )"
  if [[ "$has_data" == "0" ]]; then
    log_error "任务 $task_id 无任何可恢复数据"
    return 1
  fi
}

cmd_replay() {
  local task_id="$1"
  local from_event="${2:-}"

  require_cmd python3
  local events_log
  events_log="$(events_log_path)"

  EVENTS_LOG="$events_log" TASK_ID="$task_id" FROM_EVENT="$from_event" python3 - <<'PY'
import json, os, re

events_log = os.environ.get('EVENTS_LOG','')
task_id = os.environ.get('TASK_ID','')
from_event = (os.environ.get('FROM_EVENT','') or '').strip()

def is_match_task(ev):
  if not isinstance(ev, dict):
    return False
  tid = ev.get('taskId') or ev.get('task_id')
  return str(tid or '') == str(task_id)

def parse_threshold(v):
  if not v:
    return ('line', 1)
  if not re.match(r'^\d+$', v):
    return ('line', 1)
  n = int(v)
  if n >= 10**12:
    return ('ts', n)
  return ('line', max(1, n))

mode, th = parse_threshold(from_event)

events = []
if events_log and os.path.exists(events_log):
  with open(events_log, 'r', encoding='utf-8') as f:
    for line in f:
      line = line.strip()
      if not line:
        continue
      try:
        events.append(json.loads(line))
      except Exception:
        continue

if mode == 'line':
  start_line = th
  for i, ev in enumerate(events, start=1):
    if i < start_line:
      continue
    if is_match_task(ev):
      print(json.dumps(ev, ensure_ascii=False))
else:
  start_ts = th
  for ev in events:
    if not is_match_task(ev):
      continue
    ts = ev.get('timestamp')
    try:
      tsn = int(ts)
    except Exception:
      tsn = None
    if tsn is not None and tsn >= start_ts:
      print(json.dumps(ev, ensure_ascii=False))
PY
}

human_age() {
  local seconds="$1"
  if [[ "$seconds" -lt 0 ]]; then seconds=0; fi
  if [[ "$seconds" -lt 60 ]]; then echo "${seconds} 秒前"; return; fi
  local minutes=$(( seconds / 60 ))
  if [[ "$minutes" -lt 60 ]]; then echo "${minutes} 分钟前"; return; fi
  local hours=$(( minutes / 60 ))
  if [[ "$hours" -lt 24 ]]; then echo "${hours} 小时前"; return; fi
  local days=$(( hours / 24 ))
  echo "${days} 天前"
}

cmd_status() {
  local task_id="$1"
  local project_dir="$2"

  [[ -d "$project_dir" ]] || die "目录不存在: $project_dir"
  require_cmd python3

  local now
  now="$(date +%s)"

  # L1 Vault
  local cp_dir="$project_dir/vault/task-$task_id/checkpoints"
  local l1_ok=0
  local l1_line="L1 Vault:  ❌ 0 个 checkpoint"
  if [[ -d "$cp_dir" ]]; then
    local latest=""
    latest="$(ls -1t "$cp_dir"/*.json 2>/dev/null | head -n 1 || true)"
    local count
    count="$(ls -1 "$cp_dir"/*.json 2>/dev/null | wc -l | tr -d ' ')"
    if [[ -n "$latest" ]]; then
      local mtime
      mtime="$(stat -c %Y "$latest" 2>/dev/null || echo 0)"
      local age=$(( now - mtime ))
      local base
      base="$(basename "$latest" .json)"
      l1_ok=1
      l1_line="L1 Vault:  ✅ ${count} 个 checkpoint (最新: ${base}, $(human_age "$age"))"
    fi
  fi

  # L2 Plan
  local progress_file
  progress_file="$(progress_file_for "$project_dir" "$task_id")"
  local l2_ok=0
  local l2_line="L2 Plan:   ❌ progress.json 不存在"
  if [[ -f "$progress_file" ]]; then
    local current
    current="$(
      FILE="$progress_file" python3 - <<'PY'
import json, os
path = os.environ.get('FILE','')
try:
  with open(path,'r',encoding='utf-8') as f:
    data=json.load(f) or {}
  cur=data.get('currentStep')
  total=data.get('totalSteps')
  done=data.get('completedSteps')
  cur_s = (cur or '') if isinstance(cur,str) else ''
  if isinstance(total,int) and isinstance(done,list):
    print(f"{cur_s}/{total}")
  else:
    print(cur_s)
except Exception:
  print('')
PY
    )"
    l2_ok=1
    if [[ -n "$current" ]]; then
      l2_line="L2 Plan:   ✅ progress.json 存在 (当前: ${current})"
    else
      l2_line="L2 Plan:   ✅ progress.json 存在"
    fi
  fi

  # L3 Events
  local events_log
  events_log="$(events_log_path)"
  local l3_ok=0
  local l3_line="L3 Events: ❌ events.log 不存在"
  if [[ -f "$events_log" ]]; then
    local info
    info="$(
      EVENTS_LOG="$events_log" TASK_ID="$task_id" python3 - <<'PY'
import json, os
path=os.environ.get('EVENTS_LOG','')
task=os.environ.get('TASK_ID','')
cnt=0
latest_ts=None
if path and os.path.exists(path):
  with open(path,'r',encoding='utf-8') as f:
    for line in f:
      line=line.strip()
      if not line:
        continue
      try:
        ev=json.loads(line)
      except Exception:
        continue
      tid=ev.get('taskId') or ev.get('task_id')
      if str(tid or '')!=str(task):
        continue
      cnt += 1
      try:
        ts=int(ev.get('timestamp'))
      except Exception:
        ts=None
      if ts is not None and (latest_ts is None or ts>latest_ts):
        latest_ts=ts

print(json.dumps({'count':cnt,'latest_ts':latest_ts}, ensure_ascii=False))
PY
    )"
    local count
    count="$(printf '%s' "$info" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("count",0))')"
    local latest_ts
    latest_ts="$(printf '%s' "$info" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d.get("latest_ts") or "")')"
    if [[ "$count" != "0" ]]; then
      l3_ok=1
      local age_desc=""
      if [[ -n "$latest_ts" ]]; then
        local latest_s=$(( latest_ts / 1000 ))
        local age=$(( now - latest_s ))
        age_desc=" (最新: $(human_age "$age"))"
      fi
      l3_line="L3 Events: ✅ ${count} 个相关事件${age_desc}"
    else
      l3_line="L3 Events: ✅ 0 个相关事件"
    fi
  fi

  local health="DEGRADED"
  if [[ "$l1_ok" -eq 1 && "$l2_ok" -eq 1 && "$l3_ok" -eq 1 ]]; then
    health="HEALTHY"
  fi

  echo "$l1_line"
  echo "$l2_line"
  echo "$l3_line"
  echo "保护状态: $health"
}

cmd_hook() {
  cat <<'EOF'
# =====================
# context-guard 自动保存 Hook
#
# 用法（示例）：
#   source <(bash scripts/context-guard.sh hook)
#   context_guard_after_step "<taskId>" "<projectDir>" "<stepId>"
#
# 约定：在每个步骤完成后调用。
# =====================

context_guard_after_step() {
  local task_id="$1"
  local project_dir="$2"
  local step_id="$3"

  # 不让 hook 影响主流程
  bash "$project_dir/scripts/context-guard.sh" save --task-id "$task_id" --project "$project_dir" --step "$step_id" || true
}
EOF
}

main() {
  if [[ $# -eq 0 ]]; then
    usage
    exit 64
  fi

  local cmd="$1"; shift || true
  case "$cmd" in
    -h|--help|help) usage; return 0 ;;
    save)
      local task_id="" project_dir="" step_id=""
      while [[ $# -gt 0 ]]; do
        case "$1" in
          --task-id) task_id="${2:-}"; shift 2 ;;
          --project) project_dir="${2:-}"; shift 2 ;;
          --step) step_id="${2:-}"; shift 2 ;;
          -h|--help) usage; return 0 ;;
          *) die "未知参数: $1" ;;
        esac
      done
      [[ -n "$task_id" ]] || die "缺少参数: --task-id"
      [[ -n "$project_dir" ]] || die "缺少参数: --project"
      cmd_save "$task_id" "$project_dir" "$step_id"
      ;;
    restore)
      local task_id="" project_dir=""
      while [[ $# -gt 0 ]]; do
        case "$1" in
          --task-id) task_id="${2:-}"; shift 2 ;;
          --project) project_dir="${2:-}"; shift 2 ;;
          -h|--help) usage; return 0 ;;
          *) die "未知参数: $1" ;;
        esac
      done
      [[ -n "$task_id" ]] || die "缺少参数: --task-id"
      [[ -n "$project_dir" ]] || die "缺少参数: --project"
      cmd_restore "$task_id" "$project_dir"
      ;;
    replay)
      local task_id="" from_event=""
      while [[ $# -gt 0 ]]; do
        case "$1" in
          --task-id) task_id="${2:-}"; shift 2 ;;
          --from-event) from_event="${2:-}"; shift 2 ;;
          -h|--help) usage; return 0 ;;
          *) die "未知参数: $1" ;;
        esac
      done
      [[ -n "$task_id" ]] || die "缺少参数: --task-id"
      cmd_replay "$task_id" "$from_event"
      ;;
    status)
      local task_id="" project_dir=""
      while [[ $# -gt 0 ]]; do
        case "$1" in
          --task-id) task_id="${2:-}"; shift 2 ;;
          --project) project_dir="${2:-}"; shift 2 ;;
          -h|--help) usage; return 0 ;;
          *) die "未知参数: $1" ;;
        esac
      done
      [[ -n "$task_id" ]] || die "缺少参数: --task-id"
      [[ -n "$project_dir" ]] || die "缺少参数: --project"
      cmd_status "$task_id" "$project_dir"
      ;;
    auto-check)
      # 供 batch-runner 每 3 步自动调用
      local task_id="" project_dir=""
      while [[ $# -gt 0 ]]; do
        case "$1" in
          --task-id) task_id="${2:-}"; shift 2 ;;
          --project) project_dir="${2:-}"; shift 2 ;;
          -h|--help) usage; return 0 ;;
          *) die "未知参数: $1" ;;
        esac
      done
      if [[ -z "$task_id" || -z "$project_dir" ]]; then
        # 无参数时静默退出，不阻塞主流程
        exit 0
      fi
      # 执行检查，但不输出详细信息（只记录日志）
      cmd_status "$task_id" "$project_dir" > /dev/null 2>&1 || true
      ;;
    hook)
      cmd_hook
      ;;
    *)
      usage
      die "未知命令: $cmd"
      ;;
  esac
}

main "$@"
