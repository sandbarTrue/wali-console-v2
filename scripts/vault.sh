#!/usr/bin/env bash
# vault.sh — Context Vault 管理脚本
#
# 用法示例:
#   bash scripts/vault.sh write <taskId> critical '{"goal":"...","constraints":["..."]}'
#   bash scripts/vault.sh read <taskId> critical
#   bash scripts/vault.sh checkpoint <taskId> <stepId> '{"completed":["S1"],"context_summary":"..."}'
#   bash scripts/vault.sh restore <taskId>
#   bash scripts/vault.sh health <taskId>

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VAULT_ROOT="$REPO_ROOT/vault"

usage() {
  cat <<'EOF'
Usage:
  bash scripts/vault.sh write <taskId> <critical|decisions|constraints> <json>
  bash scripts/vault.sh read <taskId> <critical|decisions|constraints>
  bash scripts/vault.sh checkpoint <taskId> <stepId> <json>
  bash scripts/vault.sh restore <taskId>
  bash scripts/vault.sh health <taskId>
EOF
}

die() {
  echo "❌ $*" 1>&2
  exit 64
}

require_python() {
  command -v python3 >/dev/null 2>&1 || die "python3 not found (needed for JSON validation)"
}

task_dir() {
  local task_id="$1"
  echo "$VAULT_ROOT/task-$task_id"
}

normalize_kind() {
  local kind="$1"
  case "$kind" in
    critical|decisions|constraints) echo "$kind" ;;
    *) die "unknown kind '$kind' (expected critical|decisions|constraints)" ;;
  esac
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

json_pretty() {
  require_python
  python3 -c 'import sys,json; data=json.load(sys.stdin); print(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True))'
}

cmd_write() {
  [[ $# -eq 3 ]] || die "write requires: <taskId> <kind> <json>"
  local task_id="$1"
  local kind
  kind="$(normalize_kind "$2")"
  local json_in="$3"

  local dir
  dir="$(task_dir "$task_id")"
  mkdir -p "$dir"

  local tmp
  tmp="$(mktemp)"
  printf '%s' "$json_in" | json_pretty > "$tmp"
  mv "$tmp" "$dir/$kind.json"
}

cmd_read() {
  [[ $# -eq 2 ]] || die "read requires: <taskId> <kind>"
  local task_id="$1"
  local kind
  kind="$(normalize_kind "$2")"
  local file
  file="$(task_dir "$task_id")/$kind.json"
  [[ -f "$file" ]] || die "not found: $file"
  cat "$file"
}

cmd_checkpoint() {
  [[ $# -eq 3 ]] || die "checkpoint requires: <taskId> <stepId> <json>"
  local task_id="$1"
  local step_id="$2"
  local json_in="$3"

  local dir
  dir="$(task_dir "$task_id")/checkpoints"
  mkdir -p "$dir"

  local file
  file="$(normalize_step_file "$step_id")"

  local tmp
  tmp="$(mktemp)"
  printf '%s' "$json_in" | json_pretty > "$tmp"
  mv "$tmp" "$dir/$file"
}

cmd_restore() {
  [[ $# -eq 1 ]] || die "restore requires: <taskId>"
  require_python

  local task_id="$1"
  local dir
  dir="$(task_dir "$task_id")"

  TASK_ID="$task_id" VAULT_ROOT="$VAULT_ROOT" python3 - <<'PY'
import json, os, sys
from datetime import datetime, timezone

task_id = os.environ.get('TASK_ID', '')
vault_root = os.environ.get('VAULT_ROOT', '')
task_dir = os.path.join(vault_root, f"task-{task_id}")

def read_json(path):
  if not os.path.exists(path):
    return None
  with open(path, 'r', encoding='utf-8') as f:
    return json.load(f)

def iso(ts):
  return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace('+00:00','Z')

critical = read_json(os.path.join(task_dir, 'critical.json'))
decisions = read_json(os.path.join(task_dir, 'decisions.json'))
constraints = read_json(os.path.join(task_dir, 'constraints.json'))

cp_dir = os.path.join(task_dir, 'checkpoints')
checkpoints = []
if os.path.isdir(cp_dir):
  for name in os.listdir(cp_dir):
    if not name.endswith('.json'):
      continue
    path = os.path.join(cp_dir, name)
    try:
      data = read_json(path)
    except Exception:
      data = None
    st = os.stat(path)
    checkpoints.append({
      'step': os.path.splitext(name)[0],
      'file': os.path.relpath(path, start=vault_root),
      'mtime': iso(st.st_mtime),
      'data': data,
    })
  checkpoints.sort(key=lambda x: x['mtime'])

out = {
  'taskId': task_id,
  'critical': critical,
  'decisions': decisions,
  'constraints': constraints,
  'checkpoints': checkpoints,
}

print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))

# 如果没有任何数据，返回非零退出码
has_data = bool(critical or decisions or constraints or checkpoints)
if not has_data:
    sys.exit(1)
PY
}

cmd_health() {
  [[ $# -eq 1 ]] || die "health requires: <taskId>"
  require_python

  local task_id="$1"
  local dir
  dir="$(task_dir "$task_id")"

  local critical_file="$dir/critical.json"
  local cp_dir="$dir/checkpoints"

  if [[ ! -f "$critical_file" ]]; then
    echo "MISSING"
    exit 2
  fi

  if ! python3 - <<PY >/dev/null 2>&1
import json
with open(${critical_file@Q}, 'r', encoding='utf-8') as f:
  data = json.load(f)
goal = data.get('goal')
if not isinstance(goal, str) or not goal.strip():
  raise SystemExit(1)
PY
  then
    echo "MISSING"
    exit 2
  fi

  local latest=""
  if [[ -d "$cp_dir" ]]; then
    latest="$(ls -1t "$cp_dir"/*.json 2>/dev/null | head -n 1 || true)"
  fi

  if [[ -z "$latest" ]]; then
    echo "MISSING"
    exit 2
  fi

  local now
  now="$(date +%s)"
  local mtime
  mtime="$(stat -c %Y "$latest" 2>/dev/null || echo 0)"
  local age=$(( now - mtime ))

  if [[ "$age" -gt 3600 ]]; then
    echo "DEGRADED"
    exit 1
  fi

  echo "HEALTHY"
}

main() {
  [[ $# -ge 1 ]] || { usage; exit 64; }
  local cmd="$1"; shift || true

  case "$cmd" in
    write) cmd_write "$@" ;;
    read) cmd_read "$@" ;;
    checkpoint) cmd_checkpoint "$@" ;;
    restore) cmd_restore "$@" ;;
    health) cmd_health "$@" ;;
    -h|--help|help) usage ;;
    *) usage; die "unknown command '$cmd'" ;;
  esac
}

main "$@"
