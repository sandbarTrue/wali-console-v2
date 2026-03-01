#!/usr/bin/env bash
# budget-manager.sh — Token 预算管理（按任务记录 / 检查 / 汇总）
# 用法: bash scripts/budget-manager.sh <command> [参数]

set -euo pipefail

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUDGETS_FILE="$ROOT_DIR/config/budgets.json"

usage() {
  cat <<EOF
budget-manager.sh — Token 预算管理（按任务记录 / 检查 / 汇总）

用法:
  bash scripts/budget-manager.sh set --task-id <id> --budget <tokens> [--model-fallback <model>]
  bash scripts/budget-manager.sh check --task-id <id>
  bash scripts/budget-manager.sh record --task-id <id> --tokens <used> --model <name> [--step <name>]
  bash scripts/budget-manager.sh report [--task-id <id>]
  bash scripts/budget-manager.sh status

说明:
  - 配置文件: config/budgets.json
  - check 退出码: 0=ok, 1=warning(>80%), 2=exceeded(>100%)

选项:
  -h, --help  显示帮助
EOF
}

require_deps() {
  command -v node >/dev/null 2>&1 || die "缺少依赖: node"
  [[ -f "$BUDGETS_FILE" ]] || die "budgets 配置不存在: $BUDGETS_FILE"
}

node_task_state() {
  local task_id="$1"
  TASK_ID="$task_id" BUDGETS_FILE="$BUDGETS_FILE" node <<'NODE'
const fs = require('fs');

function statusFrom(total, budget) {
  if (!Number.isFinite(budget) || budget <= 0) return 'invalid_budget';
  const ratio = total / budget;
  if (ratio > 1) return 'exceeded';
  if (ratio > 0.8) return 'warning';
  return 'ok';
}

const file = process.env.BUDGETS_FILE;
const taskId = process.env.TASK_ID;

const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
const defaults = cfg.defaults || {};
const d = defaults.feature || { budget: 100000, fallback_model: 'deepseek-v3.2' };
const t = (cfg.tasks && cfg.tasks[taskId]) ? cfg.tasks[taskId] : {};

const budget = Number(t.budget ?? d.budget);
const fallback = String(t.fallback_model ?? d.fallback_model);
const total = Number(t.total ?? 0);
const remaining = budget - total;
const status = statusFrom(total, budget);
const percent = (Number.isFinite(budget) && budget > 0) ? (total / budget * 100) : 0;

process.stdout.write([
  String(budget),
  String(total),
  String(remaining),
  status,
  fallback,
  String(percent.toFixed(2)),
].join('\t'));
NODE
}

cmd_set() {
  local task_id="" budget="" fallback_model=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id) task_id="$2"; shift 2 ;;
      --budget) budget="$2"; shift 2 ;;
      --model-fallback) fallback_model="$2"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "未知参数: $1" ;;
    esac
  done

  [[ -n "$task_id" ]] || die "缺少 --task-id"
  [[ -n "$budget" ]] || die "缺少 --budget"
  [[ "$budget" =~ ^[0-9]+$ ]] || die "--budget 必须是非负整数: $budget"
  require_deps

  TASK_ID="$task_id" BUDGET="$budget" FALLBACK_MODEL="$fallback_model" BUDGETS_FILE="$BUDGETS_FILE" node <<'NODE'
const fs = require('fs');

function statusFrom(total, budget) {
  if (!Number.isFinite(budget) || budget <= 0) return 'invalid_budget';
  const ratio = total / budget;
  if (ratio > 1) return 'exceeded';
  if (ratio > 0.8) return 'warning';
  return 'ok';
}

const file = process.env.BUDGETS_FILE;
const taskId = process.env.TASK_ID;
const budget = Number(process.env.BUDGET);
const fallback = String(process.env.FALLBACK_MODEL || '').trim();

const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
cfg.tasks ||= {};

const existing = cfg.tasks[taskId] || { taskId, records: [], total: 0 };
existing.taskId = taskId;
existing.records = Array.isArray(existing.records) ? existing.records : [];
existing.total = Number(existing.total || 0);
existing.budget = budget;

if (fallback) {
  existing.fallback_model = fallback;
} else {
  const d = cfg.defaults?.feature || { fallback_model: 'deepseek-v3.2' };
  existing.fallback_model = String(existing.fallback_model || d.fallback_model);
}

existing.remaining = existing.budget - existing.total;
existing.status = statusFrom(existing.total, existing.budget);
existing.updated_at = new Date().toISOString();

cfg.tasks[taskId] = existing;
fs.writeFileSync(file, JSON.stringify(cfg, null, 2));

console.log(JSON.stringify(existing, null, 2));
NODE

  log_success "✅ 已设置预算: task=$task_id budget=$budget fallback_model=${fallback_model:-<default>}"
}

cmd_record() {
  local task_id="" tokens="" model="" step="unknown"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id) task_id="$2"; shift 2 ;;
      --tokens) tokens="$2"; shift 2 ;;
      --model) model="$2"; shift 2 ;;
      --step) step="$2"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "未知参数: $1" ;;
    esac
  done

  [[ -n "$task_id" ]] || die "缺少 --task-id"
  [[ -n "$tokens" ]] || die "缺少 --tokens"
  [[ -n "$model" ]] || die "缺少 --model"
  [[ "$tokens" =~ ^[0-9]+$ ]] || die "--tokens 必须是非负整数: $tokens"
  require_deps

  TASK_ID="$task_id" TOKENS="$tokens" MODEL="$model" STEP="$step" BUDGETS_FILE="$BUDGETS_FILE" node <<'NODE'
const fs = require('fs');

function statusFrom(total, budget) {
  if (!Number.isFinite(budget) || budget <= 0) return 'invalid_budget';
  const ratio = total / budget;
  if (ratio > 1) return 'exceeded';
  if (ratio > 0.8) return 'warning';
  return 'ok';
}

const file = process.env.BUDGETS_FILE;
const taskId = process.env.TASK_ID;
const tokens = Number(process.env.TOKENS);
const model = String(process.env.MODEL);
const step = String(process.env.STEP || 'unknown');

const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
cfg.tasks ||= {};

const defaults = cfg.defaults || {};
const d = defaults.feature || { budget: 100000, fallback_model: 'deepseek-v3.2' };

const t = cfg.tasks[taskId] || { taskId, records: [], total: 0 };
t.taskId = taskId;
t.records = Array.isArray(t.records) ? t.records : [];
t.total = Number(t.total || 0);
t.budget = Number(t.budget ?? d.budget);
t.fallback_model = String(t.fallback_model ?? d.fallback_model);

t.records.push({
  timestamp: new Date().toISOString(),
  model,
  tokens,
  step,
});

t.total = t.records.reduce((sum, r) => sum + (Number(r.tokens) || 0), 0);
t.remaining = t.budget - t.total;
t.status = statusFrom(t.total, t.budget);
t.updated_at = new Date().toISOString();

cfg.tasks[taskId] = t;
fs.writeFileSync(file, JSON.stringify(cfg, null, 2));

console.log(JSON.stringify(t, null, 2));
NODE

  log_success "✅ 已记录消耗: task=$task_id tokens=$tokens model=$model step=$step"
}

cmd_check() {
  local task_id=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id) task_id="$2"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "未知参数: $1" ;;
    esac
  done

  [[ -n "$task_id" ]] || die "缺少 --task-id"
  require_deps

  local out budget total remaining status fallback percent
  out="$(node_task_state "$task_id")"
  IFS=$'\t' read -r budget total remaining status fallback percent <<< "$out"

  log_info "task=$task_id status=$status budget=$budget total=$total remaining=$remaining (${percent}%)"

  case "$status" in
    ok)
      exit 0
      ;;
    warning)
      log_warn "⚠️ 预算已使用超过 80%: ${percent}%"
      exit 1
      ;;
    exceeded)
      log_error "❌ 预算已超支: ${percent}%"
      log_warn "建议: 将模型降级为 $fallback"
      exit 2
      ;;
    *)
      die "预算状态异常: $status"
      ;;
  esac
}

cmd_status() {
  require_deps
  BUDGETS_FILE="$BUDGETS_FILE" node <<'NODE'
const fs = require('fs');

function statusFrom(total, budget) {
  if (!Number.isFinite(budget) || budget <= 0) return 'invalid_budget';
  const ratio = total / budget;
  if (ratio > 1) return 'exceeded';
  if (ratio > 0.8) return 'warning';
  return 'ok';
}

function pad(s, w) {
  s = String(s);
  return s.length >= w ? s : s + ' '.repeat(w - s.length);
}

const file = process.env.BUDGETS_FILE;
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
const defaults = cfg.defaults || {};
const d = defaults.feature || { budget: 100000, fallback_model: 'deepseek-v3.2' };
const tasks = cfg.tasks || {};

const rows = Object.keys(tasks).sort().map((id) => {
  const t = tasks[id] || {};
  const budget = Number(t.budget ?? d.budget);
  const total = Number(t.total ?? 0);
  const remaining = budget - total;
  const status = statusFrom(total, budget);
  const fallback = String(t.fallback_model ?? d.fallback_model);
  const updatedAt = String(t.updated_at ?? '');
  return { id, status, total, budget, remaining, fallback, updatedAt };
});

if (rows.length === 0) {
  console.log('No tasks recorded.');
  process.exit(0);
}

const widths = {
  id: Math.max(6, ...rows.map(r => r.id.length)),
  status: Math.max(6, ...rows.map(r => r.status.length)),
  total: Math.max(5, ...rows.map(r => String(r.total).length)),
  budget: Math.max(6, ...rows.map(r => String(r.budget).length)),
  remaining: Math.max(9, ...rows.map(r => String(r.remaining).length)),
  fallback: Math.max(14, ...rows.map(r => r.fallback.length)),
};

console.log([
  pad('TASK', widths.id),
  pad('STATUS', widths.status),
  pad('TOTAL', widths.total),
  pad('BUDGET', widths.budget),
  pad('REMAINING', widths.remaining),
  pad('FALLBACK_MODEL', widths.fallback),
  'UPDATED_AT',
].join('  '));

for (const r of rows) {
  console.log([
    pad(r.id, widths.id),
    pad(r.status, widths.status),
    pad(r.total, widths.total),
    pad(r.budget, widths.budget),
    pad(r.remaining, widths.remaining),
    pad(r.fallback, widths.fallback),
    r.updatedAt,
  ].join('  '));
}
NODE
}

cmd_report() {
  local task_id=""

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --task-id) task_id="$2"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "未知参数: $1" ;;
    esac
  done

  require_deps
  TASK_ID_FILTER="$task_id" BUDGETS_FILE="$BUDGETS_FILE" node <<'NODE'
const fs = require('fs');

function pad(s, w) {
  s = String(s);
  return s.length >= w ? s : s + ' '.repeat(w - s.length);
}

const file = process.env.BUDGETS_FILE;
const taskFilter = String(process.env.TASK_ID_FILTER || '').trim();
const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
const tasks = cfg.tasks || {};

const rows = [];
for (const [taskId, t] of Object.entries(tasks)) {
  if (taskFilter && taskId !== taskFilter) continue;
  const recs = Array.isArray(t.records) ? t.records : [];
  const byModel = new Map();
  for (const r of recs) {
    const m = String(r.model || 'unknown');
    const tok = Number(r.tokens || 0);
    const cur = byModel.get(m) || { tokens: 0, count: 0 };
    cur.tokens += tok;
    cur.count += 1;
    byModel.set(m, cur);
  }
  if (byModel.size === 0) {
    rows.push({ taskId, model: '-', tokens: 0, count: 0 });
  } else {
    for (const [model, s] of byModel.entries()) {
      rows.push({ taskId, model, tokens: s.tokens, count: s.count });
    }
  }
}

if (rows.length === 0) {
  console.log('No records.');
  process.exit(0);
}

rows.sort((a, b) => b.tokens - a.tokens || a.taskId.localeCompare(b.taskId) || a.model.localeCompare(b.model));

const widths = {
  task: Math.max(6, ...rows.map(r => r.taskId.length)),
  model: Math.max(5, ...rows.map(r => r.model.length)),
  tokens: Math.max(6, ...rows.map(r => String(r.tokens).length)),
  count: Math.max(7, ...rows.map(r => String(r.count).length)),
};

console.log([
  pad('TASK', widths.task),
  pad('MODEL', widths.model),
  pad('TOKENS', widths.tokens),
  pad('RECORDS', widths.count),
].join('  '));

for (const r of rows) {
  console.log([
    pad(r.taskId, widths.task),
    pad(r.model, widths.model),
    pad(r.tokens, widths.tokens),
    pad(r.count, widths.count),
  ].join('  '));
}
NODE
}

main() {
  if [[ $# -eq 0 ]]; then
    usage
    exit 1
  fi

  case "$1" in
    -h|--help) usage; exit 0 ;;
    set) shift; cmd_set "$@" ;;
    record) shift; cmd_record "$@" ;;
    check) shift; cmd_check "$@" ;;
    report) shift; cmd_report "$@" ;;
    status) shift; cmd_status "$@" ;;
    *) die "未知命令: $1" ;;
  esac
}

main "$@"

