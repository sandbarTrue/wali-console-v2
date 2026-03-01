#!/usr/bin/env bash
# judge.sh — Agent-as-a-Judge：LLM 多维度代码评分
# 用法: bash scripts/judge.sh --task-id <id> --project <dir> [--model gpt-5.2] [--output reports/] [--threshold 6.0] [--dry-run]
set -euo pipefail

# ======================
# 彩色日志
# ======================
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

usage() {
  cat <<'EOF'
Agent-as-a-Judge — LLM 多维度代码评分

用法: bash scripts/judge.sh --task-id <id> --project <dir> [--model gpt-5.2] [--output reports/] [--threshold 6.0] [--dry-run]

必选参数:
  --task-id <id>         任务 ID（用于读取 proposals/<id>.md）
  --project <dir>        项目目录（git 仓库根目录）

可选参数:
  --model <name>         评分模型（默认: gpt-5.2）
  --output <dir>         输出目录（相对 project 或绝对路径，默认: reports/）
  --threshold <number>   overall 通过阈值（默认: 6.0）
  --dry-run              只列出会评审的文件，不调用 LLM
  -h, --help             显示帮助

输出:
  <output>/<taskId>-judge-report.json
  <output>/<taskId>-judge-report.md

质量门控:
  - overall >= threshold 才通过
  - 任一单项 <= 3.0 自动不通过（安全红线）
  - 不通过时退出码为 1
EOF
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

TASK_ID=""
PROJECT_DIR=""
MODEL="gpt-5.2"
OUTPUT_DIR="reports/"
THRESHOLD="6.0"
DRY_RUN=false

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id)
        TASK_ID="${2:-}"; shift 2 ;;
      --project)
        PROJECT_DIR="${2:-}"; shift 2 ;;
      --model)
        MODEL="${2:-}"; shift 2 ;;
      --output)
        OUTPUT_DIR="${2:-}"; shift 2 ;;
      --threshold)
        THRESHOLD="${2:-}"; shift 2 ;;
      --dry-run)
        DRY_RUN=true; shift ;;
      -h|--help)
        usage; exit 0 ;;
      *)
        log_error "未知参数: $1"
        usage
        exit 64
        ;;
    esac
  done

  [[ -n "$TASK_ID" ]] || { log_error "缺少 --task-id"; usage; exit 64; }
  [[ -n "$PROJECT_DIR" ]] || { log_error "缺少 --project"; usage; exit 64; }
  [[ -d "$PROJECT_DIR" ]] || die "目录不存在: $PROJECT_DIR"

  if ! python3 - <<PY >/dev/null 2>&1
import sys
float(${THRESHOLD@Q})
PY
  then
    die "--threshold 不是合法数字: $THRESHOLD"
  fi
}

resolve_output_dir() {
  local out="$1"
  if [[ "$out" = /* ]]; then
    echo "$out"
  else
    echo "$PROJECT_DIR/${out%/}"
  fi
}

resolve_proposal_file() {
  local p1="$PROJECT_DIR/proposals/$TASK_ID.md"
  local p2="$PROJECT_DIR/proposals/$TASK_ID/proposal.md"
  if [[ -f "$p1" ]]; then
    echo "$p1"; return 0
  fi
  if [[ -f "$p2" ]]; then
    echo "$p2"; return 0
  fi
  return 1
}

list_files_from_commit() {
  local commit="$1"
  git -C "$PROJECT_DIR" show --pretty=format: --name-only "$commit" 2>/dev/null | sed '/^$/d' || true
}

collect_files() {
  local proposal_file="$1"
  local tmp_out
  tmp_out="$(mktemp)"

  # 1) Vault（如果存在）
  if [[ -d "$PROJECT_DIR/vault/task-$TASK_ID" ]]; then
    python3 - "$PROJECT_DIR/vault/task-$TASK_ID" >"$tmp_out" <<'PY'
import os, re, json, sys

root = sys.argv[1]
out = []

def add(v):
  if not isinstance(v, str):
    return
  v = v.strip()
  if not v:
    return
  out.append(v)

cp_dir = os.path.join(root, 'checkpoints')
if os.path.isdir(cp_dir):
  for name in os.listdir(cp_dir):
    if not name.endswith('.json'):
      continue
    p = os.path.join(cp_dir, name)
    try:
      with open(p, 'r', encoding='utf-8') as f:
        data = json.load(f)
    except Exception:
      continue
    for k in ('files', 'files_changed', 'files_modified', 'modified_files', 'paths'):
      v = data.get(k)
      if isinstance(v, list):
        for it in v:
          add(it)

print('\n'.join(out))
PY
  fi

  # 2) task-queue.json（workspace 级别，如果能关联到 commit）
  if [[ -f "/root/.openclaw/workspace/task-queue.json" ]]; then
    timeout 5 python3 - "$TASK_ID" "/root/.openclaw/workspace/task-queue.json" 2>/dev/null | head -20 | while IFS= read -r c; do
      [[ -n "$c" ]] || continue
      if timeout 2 git -C "$PROJECT_DIR" cat-file -e "$c^{commit}" 2>/dev/null; then
        list_files_from_commit "$c"
      fi
    done >>"$tmp_out" || true
  fi

  # 3) git log 里 grep taskId（如果 commit message 有标注）
  if command -v git >/dev/null 2>&1; then
    local hit
    hit="$(git -C "$PROJECT_DIR" log -n 50 --pretty=format:%H:%s 2>/dev/null | grep -i "$TASK_ID" | head -n 1 | cut -d: -f1 || true)"
    if [[ -n "$hit" ]]; then
      list_files_from_commit "$hit" >>"$tmp_out" || true
    fi
  fi

  # 4) working tree diff（兜底）
  if command -v git >/dev/null 2>&1 && git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$PROJECT_DIR" diff --name-only 2>/dev/null >>"$tmp_out" || true
    git -C "$PROJECT_DIR" diff --name-only --cached 2>/dev/null >>"$tmp_out" || true
  fi

  # 5) 从 proposal 文本里提取可能的文件名（最后兜底，确保 dry-run 有可读输出）
  python3 - "$proposal_file" "$PROJECT_DIR" >>"$tmp_out" <<'PY'
import os, re, sys

proposal = sys.argv[1]
proj = sys.argv[2]

try:
  text = open(proposal, 'r', encoding='utf-8').read()
except Exception:
  text = ''

# 捕获类似 scripts/foo.sh、src/a.tsx、task-queue.json 等
pattern = re.compile(r"(?<![\w/.-])([\w][\w./-]*\.(?:ts|tsx|js|jsx|sh|json|yaml|yml))(?![\w/.-])")
hits = []
for m in pattern.finditer(text):
  p = m.group(1)
  # 如果是裸文件名（例如 gate.sh），尝试映射到 scripts/
  candidates = [p]
  if '/' not in p and p.endswith('.sh'):
    candidates.insert(0, 'scripts/' + p)
  if p == 'task-queue.json':
    # 常见：repo 外的 /root/.openclaw/workspace/task-queue.json，不评审；但可能 repo 内也有同名文件
    candidates = [p]

  for c in candidates:
    full = os.path.join(proj, c)
    if os.path.isfile(full):
      hits.append(c)
      break

print('\n'.join(hits))
PY

  # 过滤/去重/规范化
  python3 - "$PROJECT_DIR" "$tmp_out" <<'PY'
import os, sys

proj = os.path.realpath(sys.argv[1])
src = sys.argv[2]
seen = set()
out = []

def ok(p):
  if not p or p.startswith('#'):
    return False
  bad_prefix = (
    'node_modules/', 'out/', '.next/', 'dist/', 'build/',
    'reports/', 'verify/', 'verify-reports/', 'vault/',
  )
  for b in bad_prefix:
    if p.startswith(b):
      return False
  return True

try:
  content = open(src, 'r', encoding='utf-8', errors='replace').read()
except Exception:
  content = ''

for raw in content.splitlines():
  p = raw.strip()
  if not p:
    continue
  p = p.lstrip('./')
  # 只保留相对路径（如果传入了绝对路径，尽量转回相对）
  if os.path.isabs(p):
    try:
      rp = os.path.realpath(p)
      if rp.startswith(proj + os.sep):
        p = os.path.relpath(rp, start=proj)
      else:
        continue
    except Exception:
      continue
  if not ok(p):
    continue
  if p not in seen:
    seen.add(p)
    out.append(p)

print('\n'.join(out))
PY

  rm -f "$tmp_out"
}

build_prompt() {
  local proposal_file="$1"
  shift
  local files=("$@")
  local tmp_prompt
  tmp_prompt="$(mktemp)"

  python3 - "$TASK_ID" "$MODEL" "$THRESHOLD" "$proposal_file" "$PROJECT_DIR" "${files[@]}" >"$tmp_prompt" <<'PY'
import os, sys, datetime

task_id, model, threshold, proposal_file, proj = sys.argv[1:6]
files = sys.argv[6:]

def read_text(path, limit_bytes=12000):
  try:
    with open(path, 'rb') as f:
      b = f.read(limit_bytes)
    # utf-8 优先，失败则替换
    return b.decode('utf-8', errors='replace')
  except Exception as e:
    return f"<READ_ERROR: {e}>"

proposal = read_text(proposal_file, limit_bytes=20000)

code_blocks = []
for rel in files:
  full = os.path.join(proj, rel)
  content = read_text(full, limit_bytes=30000)
  code_blocks.append(f"\n===== FILE: {rel} =====\n{content}\n")

schema = {
  "scores": {
    "correctness": 0,
    "completeness": 0,
    "code_quality": 0,
    "error_handling": 0,
    "security": 0,
    "performance": 0,
    "maintainability": 0,
    "testing": 0,
  },
  "summary": "",
  "findings": [
    {"severity": "high", "file": "path", "line": 1, "issue": "..."}
  ]
}

prompt = f"""你是资深代码评审员（Agent-as-a-Judge）。

请基于【Proposal需求】与【任务产出代码】进行多维度评分（0-10），并给出主要问题清单。

评分维度（0-10）：
- correctness：功能正确性（是否实现proposal所有需求）
- completeness：完整性（是否遗漏边界情况）
- code_quality：代码质量（命名/结构/DRY/SOLID）
- error_handling：错误处理（异常捕获/边界检查/优雅降级）
- security：安全性（注入防护/权限检查/敏感数据）
- performance：性能（复杂度/资源/I/O）
- maintainability：可维护性（注释/模块化/可扩展）
- testing：可测试性（是否方便写测试/是否有测试覆盖）

输出要求：
1) 只输出一个 JSON 对象（不要Markdown、不要解释、不要多余文字）。
2) JSON 必须能被严格解析。
3) 分数必须是 0-10 的数字（允许小数）。
4) findings 按严重程度排序，severity 只能是 high/medium/low；line 为 1-based 整数，无法定位就填 1。
5) 你的输出只需要包含 scores/summary/findings 三个字段。
6) 不要输出 overall/pass/threshold/timestamp，这些由系统计算。

参考输出结构（示例，不要照抄内容）：
{schema}

【Proposal需求】(taskId={task_id})
"""
prompt += proposal
prompt += "\n\n【任务产出代码】\n"
prompt += "\n".join(code_blocks)

print(prompt)
PY

  echo "$tmp_prompt"
}

call_llm_and_parse() {
  local prompt_file="$1"
  local raw_out
  raw_out="$(mktemp)"

  command -v coco >/dev/null 2>&1 || die "缺少依赖: coco（非 dry-run 需要）"

  # coco 输出可能包含非 JSON 内容，后续用解析器抽取
  set +e
  timeout 600s coco -c "model.name=$MODEL" --yolo -p "$(cat "$prompt_file")" >"$raw_out" 2>&1
  local rc=$?
  set -e
  if [[ $rc -ne 0 ]]; then
    log_error "LLM 调用失败（exit=$rc），输出节选如下："
    tail -n 30 "$raw_out" >&2 || true
    rm -f "$raw_out"
    return 1
  fi

  python3 - "$raw_out" <<'PY'
import json, re, sys

path = sys.argv[1]
text = open(path, 'r', encoding='utf-8', errors='replace').read()

def try_load(s):
  try:
    return json.loads(s)
  except Exception:
    return None

# 1) fenced ```json ...```
m = re.search(r"```json\s*([\s\S]*?)```", text, re.IGNORECASE)
if m:
  obj = try_load(m.group(1).strip())
  if obj is not None:
    print(json.dumps(obj, ensure_ascii=False))
    raise SystemExit(0)

# 2) 贪婪匹配从第一个 { 到最后一个 }
start = text.find('{')
end = text.rfind('}')
if start != -1 and end != -1 and end > start:
  cand = text[start:end+1]
  obj = try_load(cand)
  if obj is not None:
    print(json.dumps(obj, ensure_ascii=False))
    raise SystemExit(0)

# 3) 尝试抽取每个可能的 JSON 对象片段（保守扫描）
for m in re.finditer(r"\{", text):
  s = m.start()
  for e in range(len(text)-1, s, -1):
    if text[e] != '}':
      continue
    obj = try_load(text[s:e+1])
    if obj is not None:
      print(json.dumps(obj, ensure_ascii=False))
      raise SystemExit(0)
  break

print(json.dumps({"error": "failed_to_extract_json"}, ensure_ascii=False))
raise SystemExit(1)
PY
  local parse_rc=$?
  rm -f "$raw_out"
  return $parse_rc
}

render_and_gate() {
  local proposal_file="$1"
  local out_dir_abs="$2"
  local json_payload="$3"

  mkdir -p "$out_dir_abs"
  local json_path="$out_dir_abs/${TASK_ID}-judge-report.json"
  local md_path="$out_dir_abs/${TASK_ID}-judge-report.md"

  local payload_file
  payload_file="$(mktemp)"
  printf '%s' "$json_payload" > "$payload_file"

  python3 - "$TASK_ID" "$MODEL" "$THRESHOLD" "$proposal_file" "$json_path" "$md_path" "$payload_file" <<'PY'
import json, os, sys
from datetime import datetime, timezone

task_id, model, threshold_s, proposal_file, json_path, md_path, payload_path = sys.argv[1:8]
threshold = float(threshold_s)

raw = open(payload_path, 'r', encoding='utf-8', errors='replace').read()
data = json.loads(raw)

required_dims = [
  'correctness','completeness','code_quality','error_handling',
  'security','performance','maintainability','testing'
]

scores = (data.get('scores') or {})
missing = [d for d in required_dims if d not in scores]
if missing:
  raise SystemExit('missing score dims: ' + ','.join(missing))

norm_scores = {}
for d in required_dims:
  v = scores.get(d)
  try:
    fv = float(v)
  except Exception:
    raise SystemExit(f'invalid score for {d}: {v!r}')
  if fv < 0 or fv > 10:
    raise SystemExit(f'score out of range for {d}: {fv}')
  norm_scores[d] = round(fv, 2)

overall = round(sum(norm_scores.values()) / len(required_dims), 2)
redline_fail = any(norm_scores[d] <= 3.0 for d in required_dims)
passed = (overall >= threshold) and (not redline_fail)

summary = data.get('summary')
if not isinstance(summary, str):
  summary = ''
summary = summary.strip()

findings = data.get('findings')
if not isinstance(findings, list):
  findings = []

def norm_finding(f):
  if not isinstance(f, dict):
    return None
  sev = str(f.get('severity', 'low')).lower().strip()
  if sev not in ('high','medium','low'):
    sev = 'low'
  file = str(f.get('file', '')).strip() or 'unknown'
  issue = str(f.get('issue', '')).strip() or 'unspecified'
  try:
    line = int(f.get('line', 1))
  except Exception:
    line = 1
  if line <= 0:
    line = 1
  return {"severity": sev, "file": file, "line": line, "issue": issue}

norm_findings = []
for f in findings:
  nf = norm_finding(f)
  if nf:
    norm_findings.append(nf)

sev_rank = {'high': 0, 'medium': 1, 'low': 2}
norm_findings.sort(key=lambda x: (sev_rank.get(x['severity'], 9), x['file'], x['line']))

ts = datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')

report = {
  "taskId": task_id,
  "model": model,
  "timestamp": ts,
  "scores": norm_scores,
  "overall": overall,
  "summary": summary,
  "findings": norm_findings,
  "pass": bool(passed),
  "threshold": threshold,
}

with open(json_path, 'w', encoding='utf-8') as f:
  json.dump(report, f, ensure_ascii=False, indent=2)

labels = required_dims
values = [norm_scores[k] for k in labels]
radar = {"labels": labels, "values": values, "max": 10}

def md_escape(s: str) -> str:
  return s.replace('|', '\\|').replace('\n', ' ')

lines = []
lines.append(f"# Judge 报告: {task_id}")
lines.append(f"> 时间: {ts} | 模型: {model} | overall: {overall} | threshold: {threshold} | 结论: {'✅ PASS' if passed else '❌ FAIL'}")
lines.append("")
lines.append("## 总结")
lines.append(summary or '（无）')
lines.append("")
lines.append("## 评分")
lines.append("| 维度 | 分数(0-10) |")
lines.append("|---|---:|")
for k in labels:
  lines.append(f"| {k} | {norm_scores[k]:.2f} |")
lines.append(f"| **overall** | **{overall:.2f}** |")
lines.append("")
lines.append("## 雷达图数据")
lines.append("```radar")
lines.append(json.dumps(radar, ensure_ascii=False))
lines.append("```")
lines.append("")
lines.append("## 主要问题 (findings)")
if norm_findings:
  lines.append("| 严重级别 | 文件 | 行 | 问题 |")
  lines.append("|---|---|---:|---|")
  for f in norm_findings[:50]:
    lines.append(f"| {f['severity']} | {md_escape(f['file'])} | {f['line']} | {md_escape(f['issue'])} |")
else:
  lines.append('（无）')
lines.append("")
lines.append("## 需求来源")
lines.append(f"- proposal: `{os.path.relpath(proposal_file, start=os.path.dirname(os.path.dirname(md_path))) if os.path.isabs(proposal_file) else proposal_file}`")

with open(md_path, 'w', encoding='utf-8') as f:
  f.write("\n".join(lines) + "\n")

print(json.dumps({
  "json_path": json_path,
  "md_path": md_path,
  "overall": overall,
  "pass": bool(passed),
  "threshold": threshold,
  "redline_fail": bool(redline_fail),
}, ensure_ascii=False))
PY

  rm -f "$payload_file"
}

send_event_bus() {
  local report_json_rel="$1"
  local report_md_rel="$2"
  local overall="$3"
  local pass="$4"

  local payload
  payload="$(python3 - "$TASK_ID" "$report_json_rel" "$report_md_rel" "$overall" "$pass" <<'PY'
import json, sys, time
task_id, rj, rm, overall, passed = sys.argv[1:6]
evt = {
  "type": "judge.completed",
  "taskId": task_id,
  "data": {
    "overall": float(overall),
    "pass": True if passed.lower() == 'true' else False,
    "report_json": rj,
    "report_md": rm,
  },
  "timestamp": int(time.time() * 1000),
}
print(json.dumps(evt, ensure_ascii=False))
PY
  )"

  # event-daemon 支持标准 Event Bus: POST /event
  set +e
  curl -s -X POST "http://127.0.0.1:3850/event" \
    -H "Content-Type: application/json" \
    -d "$payload" >/dev/null 2>&1
  local rc=$?
  set -e
  if [[ $rc -ne 0 ]]; then
    log_warn "Event Bus 推送失败（daemon 可能未启动）：judge.completed"
  else
    log_success "已发送事件：judge.completed"
  fi
}

main() {
  parse_args "$@"

  local proposal_file
  if ! proposal_file="$(resolve_proposal_file)"; then
    die "未找到 proposal 文件：$PROJECT_DIR/proposals/$TASK_ID.md"
  fi

  local out_dir_abs
  out_dir_abs="$(resolve_output_dir "$OUTPUT_DIR")"

  log_info "[1/5] 读取 proposal: $proposal_file"
  log_info "[2/5] 收集待评审文件..."

  local files_raw
  files_raw="$(collect_files "$proposal_file" || true)"
  if [[ -z "$files_raw" ]]; then
    log_warn "未定位到变更文件（vault/git diff 均为空），将只评审 proposal 里可识别的现有文件（如有）"
  fi

  if [[ "$DRY_RUN" == "true" ]]; then
    echo "待评审文件列表（dry-run，不调用 LLM）："
    if [[ -n "$files_raw" ]]; then
      local i=1
      while IFS= read -r f; do
        [[ -n "$f" ]] || continue
        echo "  $i) $f"
        i=$((i+1))
      done <<< "$files_raw"
    else
      echo "  （空）"
    fi
    exit 0
  fi

  # 非 dry-run：必须至少有一个文件，否则评审没有意义
  if [[ -z "$files_raw" ]]; then
    die "未找到任何可评审文件；请确保 vault/git diff/proposal 中能定位到产出文件"
  fi

  # 把 files_raw 读到数组
  local files=()
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    [[ -f "$PROJECT_DIR/$f" ]] || { log_warn "跳过不存在文件: $f"; continue; }
    files+=("$f")
  done <<< "$files_raw"

  [[ ${#files[@]} -gt 0 ]] || die "待评审文件全部不存在，无法继续"

  log_info "[3/5] 生成评审 Prompt（文件数: ${#files[@]}）"
  local prompt_file
  prompt_file="$(build_prompt "$proposal_file" "${files[@]}")"

  log_info "[4/5] 调用 LLM 评分（model=$MODEL）"
  local llm_json
  if ! llm_json="$(call_llm_and_parse "$prompt_file")"; then
    rm -f "$prompt_file"
    die "LLM 输出解析失败"
  fi
  rm -f "$prompt_file"

  log_info "[5/5] 生成报告 + 质量门控..."
  local gate_info
  gate_info="$(render_and_gate "$proposal_file" "$out_dir_abs" "$llm_json")"

  local report_json
  local report_md
  local overall
  local pass
  report_json="$(echo "$gate_info" | python3 -c "import sys,json; print(json.load(sys.stdin)['json_path'])")"
  report_md="$(echo "$gate_info" | python3 -c "import sys,json; print(json.load(sys.stdin)['md_path'])")"
  overall="$(echo "$gate_info" | python3 -c "import sys,json; print(json.load(sys.stdin)['overall'])")"
  pass="$(echo "$gate_info" | python3 -c "import sys,json; print(str(json.load(sys.stdin)['pass']).lower())")"

  # report 路径尽量转相对（相对 project）用于事件
  local report_json_rel
  local report_md_rel
  report_json_rel="$(python3 - "$PROJECT_DIR" "$report_json" <<'PY'
import os, sys
proj, p = sys.argv[1], sys.argv[2]
try:
  rp = os.path.realpath(p)
  rproj = os.path.realpath(proj)
  if rp.startswith(rproj + os.sep):
    print(os.path.relpath(rp, start=rproj))
  else:
    print(p)
except Exception:
  print(p)
PY
  )"
  report_md_rel="$(python3 - "$PROJECT_DIR" "$report_md" <<'PY'
import os, sys
proj, p = sys.argv[1], sys.argv[2]
try:
  rp = os.path.realpath(p)
  rproj = os.path.realpath(proj)
  if rp.startswith(rproj + os.sep):
    print(os.path.relpath(rp, start=rproj))
  else:
    print(p)
except Exception:
  print(p)
PY
  )"

  log_success "✅ 评分报告已生成: $report_json_rel"
  log_success "✅ Markdown 报告已生成: $report_md_rel"

  send_event_bus "$report_json_rel" "$report_md_rel" "$overall" "$pass"

  if [[ "$pass" == "true" ]]; then
    log_success "✅ PASS (overall=$overall, threshold=$THRESHOLD)"
    exit 0
  fi
  log_error "❌ FAIL (overall=$overall, threshold=$THRESHOLD; 或触发单项<=3红线)"
  exit 1
}

main "$@"
