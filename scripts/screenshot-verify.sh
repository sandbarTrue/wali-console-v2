#!/usr/bin/env bash
# screenshot-verify.sh — Gemini 视觉回归截图验证
# 用法: bash scripts/screenshot-verify.sh --url <url> --expect <description> [--model gemini-3-pro] [--output screenshots/] [--dry-run]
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
  cat <<EOF
截图验证脚本 — Gemini 视觉回归

用法:
  bash scripts/screenshot-verify.sh --url <url> --expect <description> [--model gemini-3-pro] [--output screenshots/] [--dry-run]

必选参数:
  --url <url>                 需要验证的页面 URL（与 --urls-file 二选一）
  --expect <description>      预期元素描述（例如："任务管理页面"）

可选参数:
  --urls-file <file>          批量 URL 文件（每行一个 URL，支持空行/以 # 开头注释）
  --screenshot <file>         直接传入已有截图文件（只支持单 URL 模式）
  --model <name>              模型名（默认: gemini-3-pro）
  --output <dir>              截图输出目录（默认: screenshots/）
  --task-id <id>              任务 ID（用于报告文件名，默认: adhoc）
  --timeout <duration>        单次 LLM 超时（默认: 180s）
  --dry-run                   只输出将验证的 URL/描述，不截图不调用模型
  -h, --help                  显示帮助

输出:
  reports/<taskId>-screenshot.json                 （单 URL）
  reports/<taskId>-screenshot-<n>.json             （批量 URL 每条）
  reports/<taskId>-screenshot.json                 （批量模式下也会生成汇总文件）

环境变量（可选）:
  SCREENSHOT_SERVICE_TEMPLATE  外部截图服务 URL 模板（包含 {{URL}} 占位符，例如 https://.../shot?url={{URL}}）

示例:
  bash scripts/screenshot-verify.sh --url http://localhost:3800 --expect "任务管理页面" --dry-run
  bash scripts/screenshot-verify.sh --urls-file /tmp/urls.txt --expect "侧边栏导航" --task-id demo-0301
EOF
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

URL=""
EXPECT=""
URLS_FILE=""
SCREENSHOT_IN=""
MODEL="gemini-3-pro"
OUTPUT_DIR="screenshots/"
TASK_ID="adhoc"
TIMEOUT="180s"
DRY_RUN=false

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少依赖: $1"
}

abs_path() {
  python3 - "$1" <<'PY'
import os, sys
p = sys.argv[1]
print(os.path.abspath(p))
PY
}

rel_to_root_or_abs() {
  python3 - "$ROOT_DIR" "$1" <<'PY'
import os, sys
root, p = sys.argv[1], sys.argv[2]
try:
  rp = os.path.realpath(p)
  rr = os.path.realpath(root)
  if rp.startswith(rr + os.sep):
    print(os.path.relpath(rp, start=rr))
  else:
    print(p)
except Exception:
  print(p)
PY
}

slugify_url() {
  python3 - "$1" <<'PY'
import re, sys
u = sys.argv[1].strip()
u = re.sub(r'^https?://', '', u, flags=re.I)
u = u.replace('/', '_')
u = re.sub(r'[^a-zA-Z0-9._-]+', '_', u)
u = re.sub(r'_+', '_', u).strip('_')
print(u or 'page')
PY
}

urlencode() {
  python3 - "$1" <<'PY'
import sys
try:
  from urllib.parse import quote
except Exception:
  from urllib import quote  # type: ignore
print(quote(sys.argv[1], safe=''))
PY
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --url)
        URL="${2:-}"; shift 2 ;;
      --urls-file)
        URLS_FILE="${2:-}"; shift 2 ;;
      --expect)
        EXPECT="${2:-}"; shift 2 ;;
      --screenshot)
        SCREENSHOT_IN="${2:-}"; shift 2 ;;
      --model)
        MODEL="${2:-}"; shift 2 ;;
      --output)
        OUTPUT_DIR="${2:-}"; shift 2 ;;
      --task-id)
        TASK_ID="${2:-}"; shift 2 ;;
      --timeout)
        TIMEOUT="${2:-}"; shift 2 ;;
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

  [[ -n "$EXPECT" ]] || { log_error "缺少参数: --expect"; usage; exit 64; }

  if [[ -n "$URL" && -n "$URLS_FILE" ]]; then
    die "--url 与 --urls-file 不能同时使用"
  fi
  if [[ -z "$URL" && -z "$URLS_FILE" ]]; then
    log_error "缺少参数: --url 或 --urls-file"
    usage
    exit 64
  fi
  if [[ -n "$SCREENSHOT_IN" && -n "$URLS_FILE" ]]; then
    die "--screenshot 仅支持单 URL 模式（不能与 --urls-file 同时使用）"
  fi
  if [[ -n "$SCREENSHOT_IN" ]]; then
    [[ -f "$SCREENSHOT_IN" ]] || die "截图文件不存在: $SCREENSHOT_IN"
  fi
  if [[ -n "$URLS_FILE" ]]; then
    [[ -f "$URLS_FILE" ]] || die "urls-file 不存在: $URLS_FILE"
  fi
}

take_screenshot_puppeteer() {
  local url="$1"
  local out="$2"
  command -v node >/dev/null 2>&1 || return 1

  set +e
  node - "$url" "$out" <<'NODE'
const fs = require('fs');
const url = process.argv[2];
const out = process.argv[3];

function die(msg) {
  console.error(msg);
  process.exit(1);
}

let puppeteer;
try {
  puppeteer = require('puppeteer');
} catch (e) {
  process.exit(2);
}

(async () => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise(r => setTimeout(r, 1500));
    await page.screenshot({ path: out, fullPage: true });
    if (!fs.existsSync(out) || fs.statSync(out).size === 0) die('screenshot_empty');
  } finally {
    await browser.close();
  }
})().catch((e) => die(String(e && e.message ? e.message : e)));
NODE
  local rc=$?
  set -e
  [[ $rc -eq 0 ]]
}

take_screenshot_openclaw_api() {
  local url="$1"
  local out="$2"
  command -v node >/dev/null 2>&1 || return 1

  set +e
  node - "$url" "$out" <<'NODE'
const http = require('http');
const fs = require('fs');
const url = process.argv[2];
const out = process.argv[3];

function apiCall(path, method, body) {
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: '127.0.0.1',
      port: 18800,
      path,
      method,
      headers: { 'Content-Type': 'application/json' },
      timeout: 30000,
    };
    const req = http.request(opts, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(data);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

(async () => {
  await apiCall('/api/navigate', 'POST', { url });
  await new Promise((r) => setTimeout(r, 3000));
  const ss = await apiCall('/api/screenshot', 'POST', { path: out });
  if (ss && ss.error) {
    console.error(JSON.stringify(ss));
    process.exit(1);
  }
  if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
    console.error('screenshot_empty');
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
});
NODE
  local rc=$?
  set -e
  [[ $rc -eq 0 ]]
}

take_screenshot_via_curl_service() {
  local url="$1"
  local out="$2"
  command -v curl >/dev/null 2>&1 || return 1
  [[ -n "${SCREENSHOT_SERVICE_TEMPLATE:-}" ]] || return 1

  local enc
  enc="$(urlencode "$url")"
  local final
  final="${SCREENSHOT_SERVICE_TEMPLATE//\{\{URL\}\}/$enc}"

  set +e
  curl -fsSL "$final" -o "$out" >/dev/null 2>&1
  local rc=$?
  set -e
  [[ $rc -eq 0 ]] || return 1
  [[ -s "$out" ]]
}

print_manual_screenshot_template() {
  local url="$1"
  local enc
  enc="$(urlencode "$url")"
  cat <<EOF
未检测到可用的自动截图方式。

可选方案 A（推荐）：安装 puppeteer 后重试
  npm i -D puppeteer

可选方案 B：配置外部截图服务
  export SCREENSHOT_SERVICE_TEMPLATE='https://<your-screenshot-service>?url={{URL}}'

可选方案 C：手动截图后传入
  bash scripts/screenshot-verify.sh --url "$url" --expect "$EXPECT" --screenshot /path/to/screenshot.png

（URL 已编码，便于用于外部服务）:
  $enc
EOF
}

build_prompt_file() {
  local url="$1"
  local screenshot_abs="$2"
  local tmp
  tmp="$(mktemp)"
  cat >"$tmp" <<EOF
以下是一个 Web 页面的截图。你可以访问本地图片文件路径来查看截图内容：

截图文件路径：${screenshot_abs}
页面 URL：${url}

请判断：
1) 页面是否正常渲染（无空白、无明显报错页面、无严重布局错乱）。
2) 是否包含以下预期元素：${EXPECT}

输出要求：
- 只输出一个 JSON 对象（不要 Markdown、不要解释、不要多余文字）。
- JSON 字段必须包含：pass（boolean）、confidence（0-1 浮点数）、findings（数组）、reason（字符串）。
- findings 每个元素为对象：{"element":string,"status":"present"|"missing"|"uncertain","note":string}
EOF
  echo "$tmp"
}

call_llm_and_parse_json() {
  local prompt_file="$1"
  local raw_out="$2"

  require_cmd coco

  # coco 输出可能包含非 JSON 内容，后续解析器抽取
  set +e
  timeout "$TIMEOUT" coco -c "model.name=$MODEL" --yolo -p "$(cat "$prompt_file")" >"$raw_out" 2>&1
  local rc=$?
  set -e
  [[ $rc -eq 0 ]] || return 1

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

print(json.dumps({"error": "failed_to_extract_json"}, ensure_ascii=False))
raise SystemExit(1)
PY
}

write_report_json() {
  local url="$1"
  local ts_utc="$2"
  local screenshot_abs="$3"
  local parsed_json="$4"
  local raw_out="$5"
  local report_path="$6"

  python3 - "$url" "$ts_utc" "$MODEL" "$screenshot_abs" "$parsed_json" "$raw_out" "$report_path" "$ROOT_DIR" <<'PY'
import json, os, sys

url, ts, model, screenshot_abs, parsed_json, raw_path, report_path, root_dir = sys.argv[1:9]

try:
  data = json.loads(parsed_json)
except Exception:
  data = {"pass": False, "confidence": 0.0, "findings": [], "reason": "parse_failed"}

passed = bool(data.get('pass'))
try:
  conf = float(data.get('confidence', 0.0))
except Exception:
  conf = 0.0
if conf < 0: conf = 0.0
if conf > 1: conf = 1.0

findings = data.get('findings')
if not isinstance(findings, list):
  findings = []

norm = []
for f in findings:
  if not isinstance(f, dict):
    continue
  element = str(f.get('element', '')).strip() or '（未命名）'
  status = str(f.get('status', 'uncertain')).strip().lower()
  if status not in ('present','missing','uncertain'):
    status = 'uncertain'
  note = str(f.get('note', '')).strip()
  norm.append({"element": element, "status": status, "note": note})

raw = open(raw_path, 'r', encoding='utf-8', errors='replace').read()

# screenshot 路径尽量转相对（相对 repo root），便于前端读取
try:
  rp = os.path.realpath(screenshot_abs)
  rr = os.path.realpath(root_dir)
  screenshot_out = os.path.relpath(rp, start=rr) if rp.startswith(rr + os.sep) else screenshot_abs
except Exception:
  screenshot_out = screenshot_abs

report = {
  "url": url,
  "timestamp": ts,
  "model": model,
  "screenshot": screenshot_out,
  "pass": bool(passed),
  "confidence": round(conf, 4),
  "findings": norm,
  "raw_response": raw,
}

os.makedirs(os.path.dirname(report_path), exist_ok=True)
with open(report_path, 'w', encoding='utf-8') as f:
  json.dump(report, f, ensure_ascii=False, indent=2)
PY
}

send_event_bus() {
  local url="$1"
  local screenshot_rel="$2"
  local report_rel="$3"
  local pass="$4"
  local confidence="$5"

  local payload
  payload="$(python3 - "$TASK_ID" "$url" "$screenshot_rel" "$report_rel" "$pass" "$confidence" <<'PY'
import json, sys, time
task_id, url, screenshot, report_json, passed, conf = sys.argv[1:7]
evt = {
  "type": "screenshot.verified",
  "taskId": task_id,
  "data": {
    "url": url,
    "screenshot": screenshot,
    "report_json": report_json,
    "pass": True if str(passed).lower() == 'true' else False,
    "confidence": float(conf),
  },
  "timestamp": int(time.time() * 1000),
}
print(json.dumps(evt, ensure_ascii=False))
PY
  )"

  set +e
  curl -s -X POST "http://127.0.0.1:3850/event" \
    -H "Content-Type: application/json" \
    -d "$payload" >/dev/null 2>&1
  local rc=$?
  set -e
  if [[ $rc -ne 0 ]]; then
    log_warn "Event Bus 推送失败（daemon 可能未启动）：screenshot.verified"
  else
    log_success "已发送事件：screenshot.verified"
  fi
}

verify_one() {
  local url="$1"
  local idx="$2" # 1-based; batch=1..n, single=0

  local out_dir_abs
  if [[ "$OUTPUT_DIR" = /* ]]; then
    out_dir_abs="${OUTPUT_DIR%/}"
  else
    out_dir_abs="$ROOT_DIR/${OUTPUT_DIR%/}"
  fi

  local reports_dir="$ROOT_DIR/reports"
  mkdir -p "$reports_dir"

  local ts_iso
  ts_iso="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

  local screenshot_abs=""
  if [[ -n "$SCREENSHOT_IN" ]]; then
    screenshot_abs="$(abs_path "$SCREENSHOT_IN")"
    log_info "使用传入截图: $screenshot_abs"
  else
    mkdir -p "$out_dir_abs"
    local slug
    slug="$(slugify_url "$url")"
    local stamp
    stamp="$(date -u +"%Y%m%d-%H%M%S")"
    screenshot_abs="$out_dir_abs/${slug}-${stamp}.png"

    log_info "[1/3] 截图: $url"
    if take_screenshot_puppeteer "$url" "$screenshot_abs"; then
      log_success "✅ puppeteer 截图成功: $(rel_to_root_or_abs "$screenshot_abs")"
    elif take_screenshot_openclaw_api "$url" "$screenshot_abs"; then
      log_success "✅ openclaw API 截图成功: $(rel_to_root_or_abs "$screenshot_abs")"
    elif take_screenshot_via_curl_service "$url" "$screenshot_abs"; then
      log_success "✅ 外部截图服务成功: $(rel_to_root_or_abs "$screenshot_abs")"
    else
      print_manual_screenshot_template "$url" >&2
      return 2
    fi
  fi

  [[ -f "$screenshot_abs" && -s "$screenshot_abs" ]] || { log_error "截图文件为空或不存在: $screenshot_abs"; return 2; }

  local prompt_file
  prompt_file="$(build_prompt_file "$url" "$screenshot_abs")"

  local raw_out
  raw_out="$(mktemp)"

  log_info "[2/3] 调用 Gemini 视觉模型（model=$MODEL）"
  local parsed
  set +e
  parsed="$(call_llm_and_parse_json "$prompt_file" "$raw_out")"
  local parse_rc=$?
  set -e
  rm -f "$prompt_file"

  if [[ $parse_rc -ne 0 ]]; then
    log_warn "LLM 输出解析失败，将以 fail 记录报告"
    parsed='{"pass":false,"confidence":0.0,"findings":[],"reason":"llm_parse_failed"}'
  fi

  local report_path
  if [[ "$idx" -eq 0 ]]; then
    report_path="$reports_dir/${TASK_ID}-screenshot.json"
  else
    report_path="$reports_dir/${TASK_ID}-screenshot-${idx}.json"
  fi

  log_info "[3/3] 生成报告: $(rel_to_root_or_abs "$report_path")"
  write_report_json "$url" "$ts_iso" "$screenshot_abs" "$parsed" "$raw_out" "$report_path"

  local report_rel
  report_rel="$(rel_to_root_or_abs "$report_path")"
  local screenshot_rel
  screenshot_rel="$(rel_to_root_or_abs "$screenshot_abs")"

  local pass
  pass="$(python3 - <<PY
import json
data=json.loads(${parsed@Q})
print(str(bool(data.get('pass'))).lower())
PY
  )"
  local confidence
  confidence="$(python3 - <<PY
import json
data=json.loads(${parsed@Q})
try:
  c=float(data.get('confidence',0.0))
except Exception:
  c=0.0
if c<0: c=0.0
if c>1: c=1.0
print(c)
PY
  )"

  rm -f "$raw_out"

  send_event_bus "$url" "$screenshot_rel" "$report_rel" "$pass" "$confidence"

  if [[ "$pass" == "true" ]]; then
    log_success "✅ PASS (confidence=$confidence)"
    return 0
  fi
  log_error "❌ FAIL (confidence=$confidence)"
  return 1
}

main() {
  parse_args "$@"

  if [[ "$DRY_RUN" == "true" ]]; then
    if [[ -n "$URL" ]]; then
      log_info "[DRY-RUN] URL: $URL"
      log_info "[DRY-RUN] EXPECT: $EXPECT"
    else
      log_info "[DRY-RUN] URLS_FILE: $URLS_FILE"
      log_info "[DRY-RUN] EXPECT: $EXPECT"
      log_info "[DRY-RUN] 将读取 URL 列表并逐个验证（dry-run 不执行）"
    fi
    exit 0
  fi

  require_cmd python3

  local failures=0

  if [[ -n "$URL" ]]; then
    verify_one "$URL" 0 || failures=$((failures+1))
  else
    local i=0
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%%$'\r'}"
      [[ -n "$line" ]] || continue
      [[ "$line" == \#* ]] && continue
      i=$((i+1))
      log_info "========== [${i}] 验证开始 =========="
      if ! verify_one "$line" "$i"; then
        failures=$((failures+1))
      fi
    done <"$URLS_FILE"

    # 生成批量汇总（覆盖写）
    python3 - "$ROOT_DIR/reports/${TASK_ID}-screenshot.json" "$TASK_ID" "$MODEL" "$failures" "$i" <<'PY'
import json, os, sys
path, task_id, model, failures_s, total_s = sys.argv[1:6]
failures = int(failures_s)
total = int(total_s)
ts = __import__('datetime').datetime.utcnow().replace(microsecond=0).isoformat() + 'Z'

items = []
for n in range(1, total+1):
  p = os.path.join(os.path.dirname(path), f"{task_id}-screenshot-{n}.json")
  try:
    with open(p, 'r', encoding='utf-8') as f:
      r = json.load(f)
    items.append({
      'url': r.get('url'),
      'pass': bool(r.get('pass')),
      'confidence': r.get('confidence'),
      'report': os.path.basename(p),
      'screenshot': r.get('screenshot'),
    })
  except Exception:
    items.append({ 'url': None, 'pass': False, 'confidence': 0.0, 'report': os.path.basename(p), 'screenshot': None })

out = {
  'taskId': task_id,
  'timestamp': ts,
  'model': model,
  'pass': (failures == 0 and total > 0),
  'summary': { 'total': total, 'failed': failures, 'passed': max(0, total - failures) },
  'results': items,
}
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path, 'w', encoding='utf-8') as f:
  json.dump(out, f, ensure_ascii=False, indent=2)
PY
  fi

  if [[ $failures -gt 0 ]]; then
    exit 1
  fi
  exit 0
}

main "$@"
