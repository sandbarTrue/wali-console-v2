#!/usr/bin/env node
/**
 * event-daemon.js - 事件驱动任务管道
 *
 * 功能：
 * - 文件监听：监听 /tmp/task-done-*.json 文件创建
 * - Screen 监控：30 秒轮询检测 session 异常退出
 * - HTTP 端点：接收内部推送事件（端口 3850）
 * - 事件处理：触发 update-task.sh / refresh-stats.sh / notify.sh
 * - 调度集成：与 scheduler.js 联动处理 execution 完成
 * - Proposal 确认：提供 /approve 和 /reject 端点
 *
 * 数据结构（v2）:
 * - task.executions: 执行记录列表（调度单元）
 * - execution.steps: 具体步骤列表（展示用，不调度）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile, execSync } = require('child_process');
const WebSocket = require('ws');

/**
 * 读取布尔类型环境变量。
 * @param {string} name 环境变量名
 * @param {boolean} defaultValue 默认值
 * @returns {boolean}
 */
function parseBoolEnv(name, defaultValue) {
  const v = process.env[name];
  if (v == null) return defaultValue;
  return !['0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
}

/**
 * 读取整数类型环境变量。
 * @param {string} name 环境变量名
 * @param {number} defaultValue 默认值
 * @param {number} min 最小值（包含）
 * @param {number} max 最大值（包含）
 * @returns {number}
 */
function parseIntEnv(name, defaultValue, min, max) {
  const v = process.env[name];
  if (v == null) return defaultValue;
  const n = Number.parseInt(String(v).trim(), 10);
  if (!Number.isFinite(n)) return defaultValue;
  if (min != null && n < min) return min;
  if (max != null && n > max) return max;
  return n;
}

// 引入调度器
let scheduler = null;
try {
  scheduler = require('../scripts/scheduler.js');
  console.log('[startup] Scheduler module loaded');
} catch (e) {
  console.error('[startup] Failed to load scheduler module:', e.message);
}

const PORT = 3850;
const WS_PORT = 3851;
const TMP_DIR = '/tmp';
const ARCHIVE_DIR = '/tmp/event-archive';
const TASK_DONE_PATTERN = /^task-done-.*\.json$/;
const EVENT_LOG = '/tmp/event-daemon-events.jsonl';
const DEADLETTER_LOG = '/tmp/event-daemon-deadletter.jsonl';
// Event Bus 持久化（运行时生成；JSON Lines）
const BUS_EVENT_LOG = path.join(__dirname, 'events.log');
const SCRIPTS_DIR = path.join(__dirname, '../scripts');
// 通知配置：统一用 IM API 发到 Kola管理后台群（不再用 webhook，webhook 绑错群了）
const FEISHU_APP_ID = process.env.FEISHU_APP_ID || 'cli_a3107947517f500e';
const FEISHU_APP_SECRET = process.env.FEISHU_APP_SECRET || '';
const NOTIFY_CHAT_ID = 'oc_65c02a2595b09ed2cc8efc4871363e4c';
var _tenantTokenCache = { token: null, expiresAt: 0 };

// ========== Agent 通信（Event Bus 升级） ==========
/**
 * Agent 间通信事件类型（新增，additive）。
 * @type {{
 *  AGENT_REGISTERED: string,
 *  AGENT_OFFLINE: string,
 *  AGENT_MESSAGE: string,
 *  DEPENDENCY_READY: string,
 *  CONFLICT_DETECTED: string,
 * }}
 */
const AGENT_EVENT_TYPES = {
  AGENT_REGISTERED: 'agent.registered',
  AGENT_OFFLINE: 'agent.offline',
  AGENT_MESSAGE: 'agent.message',
  DEPENDENCY_READY: 'dependency.ready',
  CONFLICT_DETECTED: 'conflict.detected',
};

/** @type {{DEP_DONE: string, CONFLICT: string, HANDOFF: string}} */
const AGENT_MESSAGE_TYPES = {
  DEP_DONE: 'dependency_done',
  CONFLICT: 'conflict',
  HANDOFF: 'handoff',
};

/** @type {{RUNNING: string, IDLE: string, WAITING: string}} */
const AGENT_HEARTBEAT_STATUS = {
  RUNNING: 'running',
  IDLE: 'idle',
  WAITING: 'waiting',
};

const AGENT_HEARTBEAT_TIMEOUT_MS = parseIntEnv('AGENT_HEARTBEAT_TIMEOUT_MS', 5 * 60 * 1000, 10 * 1000, 60 * 60 * 1000);
const AGENT_MESSAGE_MAX_PER_AGENT = parseIntEnv('AGENT_MESSAGE_MAX_PER_AGENT', 200, 10, 5000);
const AGENT_MESSAGE_TTL_MS = parseIntEnv('AGENT_MESSAGE_TTL_MS', 60 * 60 * 1000, 60 * 1000, 24 * 60 * 60 * 1000);

// ========== Event Bus 标准事件类型 ==========
const EVENT_TYPES = {
  TASK_CREATED: 'task.created',
  TASK_UPDATED: 'task.updated',
  PLAN_GENERATED: 'plan.generated',
  PLAN_APPROVED: 'plan.approved',
  CHECKLIST_REVIEWED: 'checklist.reviewed',
  STEP_STARTED: 'step.started',
  STEP_COMPLETED: 'step.completed',
  VERIFY_RESULT: 'verify.result',
  AGENT_STATUS: 'agent.status',
  TASK_COMPLETED: 'task.completed',
  NOTIFY_SEND: 'notify.send',
};

// ========== Event Bus 通知规则（可通过环境变量覆盖） ==========
// - EVENT_NOTIFY_ENABLED=0 关闭所有通知
// - EVENT_NOTIFY_TYPES=checklist.reviewed,verify.result,task.completed 仅开启白名单类型
const EVENT_NOTIFY_ENABLED = String(process.env.EVENT_NOTIFY_ENABLED || '1') !== '0';
const EVENT_NOTIFY_TYPES = String(process.env.EVENT_NOTIFY_TYPES || '').trim();
const EVENT_NOTIFY_TYPE_SET = EVENT_NOTIFY_TYPES
  ? new Set(EVENT_NOTIFY_TYPES.split(',').map(function(s) { return s.trim(); }).filter(Boolean))
  : null;

// ========== 任务同步到 Hub ==========
const TASK_FILE = '/root/.openclaw/workspace/task-queue.json';
const HUB_HOST = '127.0.0.1';
const HUB_PORT = 3900;
const HUB_PATH = '/api/tasks/sync';

function mapTaskState(state) {
  const s = String(state || '').toUpperCase();
  switch (s) {
    case 'PROPOSED': return 'proposed';
    case 'PENDING_APPROVAL': return 'pending_approval';
    case 'PENDING_PROPOSAL_REVIEW': return 'pending_approval';
    case 'APPROVED':
    case 'REGISTERED': return 'registered';
    case 'EXECUTING': return 'executing';
    case 'CODE_DONE':
    case 'AUTO_VERIFYING': return 'verifying';
    case 'MANUAL_VERIFYING': return 'verifying';
    case 'PENDING_FINAL_REVIEW': return 'pending_final';
    case 'COMPLETED': return 'done';
    case 'BLOCKED': return 'blocked';
    case 'CANCELLED': return 'cancelled';
    default: return (String(state || '').toLowerCase() || 'registered');
  }
}

function mapExecutionState(state) {
  if (!state) return '';
  const s = state.toLowerCase();
  // Map task-queue.json state values to frontend-expected status
  if (s === 'completed' || s === 'done' || s === 'success') return 'success';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'running' || s === 'active' || s === 'executing') return 'running';
  if (s === 'skipped') return 'skipped';
  return s;
}

function convertExecutionFormat(exec) {
  if (!exec || typeof exec !== 'object') return exec;
  // Calculate duration from start/end times if duration_ms not provided
  var durationMs = exec.duration_ms != null ? exec.duration_ms : exec.duration;
  if (durationMs == null && exec.start_time && exec.end_time) {
    durationMs = new Date(exec.end_time).getTime() - new Date(exec.start_time).getTime();
  }
  // Infer executor_icon from executor name
  var icon = exec.executor_icon || '⚙️';
  if (!exec.executor_icon && exec.executor) {
    var ex = exec.executor.toLowerCase();
    if (ex.includes('coco')) icon = '🤖';
    else if (ex.includes('kola') || ex.includes('opus')) icon = '🧠';
    else if (ex.includes('claude code') || ex.includes('cc')) icon = '💻';
    else if (ex.includes('周军') || ex.includes('human')) icon = '👤';
  }
  // Build name from summary or commit if not provided
  var name = exec.name || exec.title || exec.summary || '执行记录';
  if (exec.commit && !name.includes(exec.commit)) {
    name = name + ' (' + exec.commit + ')';
  }
  return {
    id: exec.id,
    name: name,
    executor: exec.executor,
    executor_icon: icon,
    model: exec.model,
    status: mapExecutionState(exec.status || exec.state),
    duration_ms: durationMs,
    cost_usd: exec.cost_usd != null ? exec.cost_usd : exec.cost,
    token_count: exec.token_count != null ? exec.token_count : null,
    retry_of: exec.retry_of,
    verify_result: exec.verify_result,
    steps: Array.isArray(exec.steps) ? exec.steps : [],
    error: exec.error,
    commit: exec.commit,
    files_changed: exec.files_changed,
    lines_added: exec.lines_added,
    lines_removed: exec.lines_removed,
    prompt: exec.prompt || null,
    started_at: exec.started_at || exec.start_time || null,
    finished_at: exec.finished_at || exec.ended_at || exec.end_time || null,
    type: exec.type || null,
  };
}

function inferWorkflowPhase(task) {
  const status = mapTaskState(task.status || task.state);
  const hasExec = Array.isArray(task.executions) && task.executions.length > 0;
  const hasVerify = !!(task.verify_report || task.verify_result || task.screenshot_result);
  const hasSolution = !!task.solution;
  const hasProposal = !!task.proposal;

  if (['done', 'completed', 'verified', 'notified'].includes(status)) return 'done';
  if (hasVerify) return 'verified';
  if (hasExec) return 'executed';
  if (status === 'executing') return 'executing';
  if (hasSolution) return 'solution';
  if (status === 'proposed') return 'solution';
  if (hasProposal || status === 'pending_approval') return 'proposal';
  return 'created';
}

function scanVerifyReports(taskId) {
  const vrDir = path.join('/root/.openclaw/workspace/wali-console', 'verify-reports');
  const results = [];
  try {
    if (fs.existsSync(vrDir) && fs.statSync(vrDir).isDirectory()) {
      for (const f of fs.readdirSync(vrDir)) {
        if (f.includes(taskId) && f.endsWith('.md')) {
          try {
            const content = fs.readFileSync(path.join(vrDir, f), 'utf-8').substring(0, 3000);
            results.push({ path: f, summary: content, result: 'REPORT', timestamp: new Date().toISOString() });
          } catch { /* skip */ }
        }
      }
    }
  } catch { /* skip */ }
  return results;
}

function readFileContent(filePath, maxLen) {
  if (!filePath || typeof filePath !== 'string' || !filePath.endsWith('.md')) return null;
  const bases = ['/root/.openclaw/workspace/wali-console', '/root/.openclaw/workspace'];
  for (const base of bases) {
    try {
      const full = filePath.startsWith('/') ? filePath : path.join(base, filePath);
      if (fs.existsSync(full)) return fs.readFileSync(full, 'utf-8').substring(0, maxLen || 5000);
    } catch { /* skip */ }
  }
  return null;
}

function convertTaskFormat(task) {
  if (!task || typeof task !== 'object') return task;

  // 自动推断 workflow_phase
  const workflow_phase = task.workflow_phase || inferWorkflowPhase(task);

  // 读取各阶段文档内容
  const proposalContent = task.proposal && task.proposal.endsWith('.md') ? (() => {
    try {
      const fullPath = path.join('/root/.openclaw/workspace', task.proposal);
      return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf-8').substring(0, 5000) : null;
    } catch { return null; }
  })() : task.proposal;

  const solutionContent = readFileContent(task.solution);
  const testcaseContent = readFileContent(task.testcase);

  // 聚合 verify_reports：task-queue.json 中的 + verify-reports/ 目录扫描
  let verify_reports = [];
  if (Array.isArray(task.verify_reports) && task.verify_reports.length > 0) {
    verify_reports = task.verify_reports;
  } else if (Array.isArray(task.verify_report)) {
    verify_reports = task.verify_report;
  } else if (typeof task.verify_report === 'string') {
    const fp = task.verify_report.startsWith('/') ? task.verify_report : path.join('/root/.openclaw/workspace', task.verify_report);
    const content = (() => { try { return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf-8').substring(0, 3000) : task.verify_report; } catch { return task.verify_report; } })();
    verify_reports = [{ result: task.verify_result?.pass ? 'PASS' : 'FAIL', summary: content, timestamp: task.finished_at || new Date().toISOString(), verify_result: task.verify_result || null }];
  }
  // 如果还是空，尝试扫描 verify-reports 目录
  if (verify_reports.length === 0) {
    verify_reports = scanVerifyReports(task.id);
  }

  const out = {
    id: task.id,
    title: task.title || task.name,
    status: mapTaskState(task.status || task.state),
    goal: task.goal || task.description,
    source: task.source,
    proposal: task.proposal,
    proposalContent,
    solutionContent: solutionContent || undefined,
    testcaseContent: testcaseContent || undefined,
    created_at: task.created_at,
    priority: task.priority,
    workflow_phase,
    executionDetails: Array.isArray(task.executions) ? task.executions.map(convertExecutionFormat) : Array.isArray(task.executionDetails) ? task.executionDetails.map(convertExecutionFormat) : [],
    verify_reports,
    // 飞书链接
    feishuUrls: {
      proposal: task.proposal_feishu_url || null,
      solution: task.solution_feishu_url || null,
      testcase: task.testcase_feishu_url || null,
      verify: task.verify_feishu_url || null,
    },
  };
  // 直接透传其他可能字段
  for (const k of Object.keys(task)) {
    if (out[k] === undefined && !['name','state','description','executions','verify_report'].includes(k)) {
      out[k] = task[k];
    }
  }
  return out;
}

async function syncTasksToHub() {
  try {
    if (!fs.existsSync(TASK_FILE)) {
      console.warn('[task-sync] Task file not found:', TASK_FILE);
      return;
    }
    const raw = fs.readFileSync(TASK_FILE, 'utf8');
    const data = JSON.parse(raw || '{}');
    const tasks = Array.isArray(data.tasks) ? data.tasks.map(convertTaskFormat) : [];

    const payload = JSON.stringify({ tasks });
    const options = {
      hostname: HUB_HOST,
      port: HUB_PORT,
      path: HUB_PATH,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    };

    await new Promise((resolve, reject) => {
      const req = http.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => body += chunk);
        res.on('end', () => {
          try {
            const info = JSON.parse(body || '{}');
            console.log(`[task-sync] Pushed ${tasks.length} tasks → Hub (${res.statusCode})`, info);
          } catch {
            console.log(`[task-sync] Pushed ${tasks.length} tasks → Hub (${res.statusCode})`);
          }
          resolve();
        });
      });
      req.on('error', (e) => {
        console.error('[task-sync] Failed to push:', e.message);
        reject(e);
      });
      req.write(payload);
      req.end();
    });
  } catch (e) {
    console.error('[task-sync] Failed:', e.message);
  }
}

// Daemon 状态
const state = {
  startTime: Date.now(),
  eventCount: 0,
  lastEventTime: null,
  events: [],  // 最近 50 个事件
  opusExecutions: new Map(), // Opus 执行追踪: exec_id -> { task_id, start_time }
  // Agent 注册表: agentId -> { agentId, taskId, pid?, status, registeredAt, lastHeartbeatAt, offlineAt? }
  agents: new Map(),
  // Agent 消息队列: agentId -> Array<{ id, from, to, type, data, timestamp }>
  agentMessages: new Map(),
  // 若消息按 taskId 发送但当前无对应 agent 注册，则暂存: taskId -> Array<message>
  pendingMessagesByTaskId: new Map(),
  // batch 依赖图缓存: batchDir -> { loadedAt, depsByTodo: Map<string,string[]>, reverseByTodo: Map<string,string[]> }
  batchDepGraphCache: new Map(),
};

// WebSocket 客户端列表（广播用）
var wss = null;
var wsClients = new Set();
// Agent WS 连接索引（用于点对点消息推送）
var wsAgentIdBySocket = new Map();
var wsSocketsByAgentId = new Map();

/**
 * 从 http 请求读取 JSON body。
 * @param {import('http').IncomingMessage} req
 * @returns {Promise<any>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', function(chunk) {
      body += chunk;
      // 防止异常大 body
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', function() {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', function(e) {
      reject(e);
    });
  });
}

/**
 * @param {unknown} v
 * @returns {Record<string, any>}
 */
function asObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/**
 * @param {unknown} v
 * @returns {string}
 */
function asNonEmptyString(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : '';
}

/**
 * @param {string} agentId
 * @returns {Array<{ id: string, from: string, to: string, type: string, data: any, timestamp: number }>}
 */
function getAgentQueue(agentId) {
  const q = state.agentMessages.get(agentId);
  if (q) return q;
  const next = [];
  state.agentMessages.set(agentId, next);
  return next;
}

/**
 * 清理过期消息，避免无限增长。
 */
function pruneAgentMessageQueues() {
  const now = Date.now();
  state.agentMessages.forEach(function(q, agentId) {
    if (!Array.isArray(q) || q.length === 0) return;
    const kept = q.filter(function(m) {
      return m && typeof m.timestamp === 'number' && (now - m.timestamp) <= AGENT_MESSAGE_TTL_MS;
    });
    if (kept.length > AGENT_MESSAGE_MAX_PER_AGENT) {
      state.agentMessages.set(agentId, kept.slice(-AGENT_MESSAGE_MAX_PER_AGENT));
    } else {
      state.agentMessages.set(agentId, kept);
    }
  });
}

/**
 * 解析 ws 客户端消息，用于 agent 订阅。
 * @param {unknown} raw
 * @returns {{ type: string, agentId?: string } | null}
 */
function parseWsClientMessage(raw) {
  try {
    const obj = JSON.parse(String(raw || ''));
    const type = asNonEmptyString(obj && obj.type);
    const agentId = asNonEmptyString(obj && (obj.agentId || obj.agent_id));
    if (!type) return null;
    return { type: type, agentId: agentId || undefined };
  } catch {
    return null;
  }
}

/**
 * 将某个 WS 连接绑定到 agentId（用于点对点消息推送）。
 * @param {WebSocket} ws
 * @param {string} agentId
 */
function bindWsToAgent(ws, agentId) {
  if (!agentId) return;
  // 清理旧绑定
  const prev = wsAgentIdBySocket.get(ws);
  if (prev && prev !== agentId) {
    const s = wsSocketsByAgentId.get(prev);
    if (s) {
      s.delete(ws);
      if (s.size === 0) wsSocketsByAgentId.delete(prev);
    }
  }

  wsAgentIdBySocket.set(ws, agentId);
  let set = wsSocketsByAgentId.get(agentId);
  if (!set) {
    set = new Set();
    wsSocketsByAgentId.set(agentId, set);
  }
  set.add(ws);
}

/**
 * 推送某个 agent 队列中的消息到其 WS（若存在连接）。
 * @param {string} agentId
 */
function tryPushAgentQueueToWs(agentId) {
  const set = wsSocketsByAgentId.get(agentId);
  if (!set || set.size === 0) return;

  const q = getAgentQueue(agentId);
  if (!q.length) return;

  // 不从队列中移除，避免 ws 断线丢消息；Agent 可通过 GET /agent/messages 拉取并确认
  const payload = safeJson({ type: 'agent.messages', agentId: agentId, messages: q.slice(-50), timestamp: Date.now() });
  set.forEach(function(ws) {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    } catch {
      // ignore
    }
  });
}

/**
 * 根据 taskId 找到对应已注册的 agentId 列表。
 * @param {string} taskId
 * @returns {string[]}
 */
function findAgentsByTaskId(taskId) {
  if (!taskId) return [];
  const res = [];
  state.agents.forEach(function(a) {
    if (a && a.taskId === taskId) res.push(a.agentId);
  });
  return res;
}

/**
 * 投递消息（入队 + 触发 ws 推送 + 广播 bus 事件）。
 * @param {{from: string, to: string, type: string, data: any}} input
 * @returns {{ id: string, from: string, to: string, type: string, data: any, timestamp: number }}
 */
function enqueueAgentMessage(input) {
  const now = Date.now();
  const id = 'msg_' + now + '_' + Math.random().toString(16).slice(2);
  const msg = {
    id: id,
    from: String(input.from || ''),
    to: String(input.to || ''),
    type: String(input.type || ''),
    data: input.data != null ? input.data : {},
    timestamp: now,
  };

  const q = getAgentQueue(msg.to);
  q.push(msg);
  if (q.length > AGENT_MESSAGE_MAX_PER_AGENT) {
    q.splice(0, q.length - AGENT_MESSAGE_MAX_PER_AGENT);
  }

  // 广播一条总线事件（不影响现有广播，新增 additive）
  try {
    handleBusEvent({
      type: AGENT_EVENT_TYPES.AGENT_MESSAGE,
      taskId: msg.to,
      data: { messageId: msg.id, from: msg.from, to: msg.to, type: msg.type, data: msg.data },
      timestamp: now,
    });
  } catch {
    // ignore
  }

  // 尝试 ws 推送（不 ack）
  tryPushAgentQueueToWs(msg.to);
  return msg;
}

/**
 * 将消息暂存到 taskId，等待对应 agent 注册后再投递。
 * @param {string} taskId
 * @param {{from: string, to: string, type: string, data: any}} input
 */
function stashMessageByTaskId(taskId, input) {
  if (!taskId) return;
  const list = state.pendingMessagesByTaskId.get(taskId) || [];
  list.push({ from: input.from, to: input.to, type: input.type, data: input.data, timestamp: Date.now() });
  // 控制规模
  if (list.length > AGENT_MESSAGE_MAX_PER_AGENT) {
    list.splice(0, list.length - AGENT_MESSAGE_MAX_PER_AGENT);
  }
  state.pendingMessagesByTaskId.set(taskId, list);
}

/**
 * 领取并清空某 agent 的消息队列。
 * @param {string} agentId
 * @returns {Array<{ id: string, from: string, to: string, type: string, data: any, timestamp: number }>}
 */
function drainAgentMessages(agentId) {
  pruneAgentMessageQueues();
  const q = getAgentQueue(agentId);
  const out = q.slice();
  q.length = 0;
  return out;
}

/**
 * 标记超时 agent 为 offline，并广播事件。
 */
function markOfflineAgents() {
  const now = Date.now();
  state.agents.forEach(function(a) {
    if (!a || !a.agentId) return;
    const last = typeof a.lastHeartbeatAt === 'number' ? a.lastHeartbeatAt : 0;
    const isOffline = (now - last) > AGENT_HEARTBEAT_TIMEOUT_MS;
    if (isOffline && !a.offlineAt) {
      a.offlineAt = now;
      try {
        handleBusEvent({
          type: AGENT_EVENT_TYPES.AGENT_OFFLINE,
          taskId: a.taskId,
          data: { agentId: a.agentId, taskId: a.taskId, lastHeartbeatAt: a.lastHeartbeatAt },
          timestamp: now,
        });
      } catch {
        // ignore
      }
    }
    if (!isOffline && a.offlineAt) {
      // 恢复在线：清空 offlineAt（不新增事件类型，保持 additive）
      a.offlineAt = null;
    }
  });
}

function safeJson(obj) {
  try { return JSON.stringify(obj); } catch (e) { return JSON.stringify({ type: 'error', error: 'json_stringify_failed' }); }
}

function broadcastWs(eventObj) {
  if (!wsClients || wsClients.size === 0) return;
  var payload = safeJson(eventObj);
  wsClients.forEach(function(ws) {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      } else {
        wsClients.delete(ws);
      }
    } catch (e) {
      wsClients.delete(ws);
    }
  });
}

function startWebSocketServer() {
  if (wss) return;
  wss = new WebSocket.Server({ port: WS_PORT });
  wss.on('connection', function(ws) {
    wsClients.add(ws);
    // 客户端连接后自动订阅所有事件（默认广播所有事件）
    ws.send(safeJson({ type: 'system.connected', timestamp: Date.now(), data: { subscribed: 'all' } }));
    ws.on('message', function(raw) {
      // additive：允许 agent 通过 ws 声明身份，用于点对点消息推送
      const msg = parseWsClientMessage(raw);
      if (!msg) return;
      if ((msg.type === 'agent.subscribe' || msg.type === 'agent.register') && msg.agentId) {
        bindWsToAgent(ws, msg.agentId);
        // 立刻推一波未 ack 消息（不清队列）
        tryPushAgentQueueToWs(msg.agentId);
      }
    });
    function cleanupWs() {
      wsClients.delete(ws);
      const agentId = wsAgentIdBySocket.get(ws);
      if (agentId) {
        wsAgentIdBySocket.delete(ws);
        const set = wsSocketsByAgentId.get(agentId);
        if (set) {
          set.delete(ws);
          if (set.size === 0) wsSocketsByAgentId.delete(agentId);
        }
      }
    }
    ws.on('close', cleanupWs);
    ws.on('error', cleanupWs);
  });
  wss.on('listening', function() {
    console.log('[ws] WebSocket Server listening on port ' + WS_PORT);
  });
  wss.on('error', function(err) {
    console.error('[ws] WebSocket Server error:', err && err.message ? err.message : err);
  });
}

function appendJsonl(filePath, obj) {
  try {
    fs.appendFileSync(filePath, safeJson(obj) + '\n');
    return true;
  } catch (e) {
    console.error('[log] Failed to append jsonl:', filePath, e.message);
    return false;
  }
}

function isLegacyEvent(obj) {
  // 旧事件：task_completed/task_failed/execution.complete 等，常见字段为 task_id/payload/source/session
  if (!obj || typeof obj !== 'object') return true;
  // Event Bus 标准字段出现时，优先按新格式处理（避免被 source/session 等字段误判为旧格式）
  if (obj.taskId != null || obj.data != null) return false;
  if (obj.task_id || obj.payload || obj.session || obj.source) return true;
  // 兼容旧逻辑：已有系统可能直接 POST {type:"execution.complete", ...}
  if (String(obj.type || '').includes('_') || String(obj.type || '').includes('execution.')) return true;
  return false;
}

function normalizeBusEvent(input) {
  var e = input && typeof input === 'object' ? input : {};
  var type = String(e.type || '').trim();
  if (!type) throw new Error('Missing field: type');

  var taskId = e.taskId || e.task_id || null;
  if (taskId != null) taskId = String(taskId);

  var data = e.data != null ? e.data : (e.payload != null ? e.payload : undefined);
  if (data != null && typeof data !== 'object') {
    // 允许 data 透传字符串/数字，但保证是 JSON 可序列化
    data = { value: data };
  }

  var ts = e.timestamp;
  // 标准：timestamp 为 number（ms）。兼容：timestamp 为 ISO string。
  if (ts == null) {
    ts = Date.now();
  } else if (typeof ts === 'string') {
    var p = Date.parse(ts);
    ts = isNaN(p) ? Date.now() : p;
  } else if (typeof ts !== 'number') {
    ts = Date.now();
  }

  return { type: type, taskId: taskId || undefined, data: data, timestamp: ts };
}

function shouldNotify(busEvent) {
  if (!EVENT_NOTIFY_ENABLED) return false;
  if (EVENT_NOTIFY_TYPE_SET && !EVENT_NOTIFY_TYPE_SET.has(busEvent.type)) return false;

  if (busEvent.type === EVENT_TYPES.CHECKLIST_REVIEWED) return true;
  if (busEvent.type === EVENT_TYPES.TASK_COMPLETED) return true;
  if (busEvent.type === EVENT_TYPES.VERIFY_RESULT) {
    var d = busEvent.data || {};
    // failed 判断：status/result/ok/pass
    if (d.status === 'failed' || d.result === 'failed') return true;
    if (d.ok === false || d.pass === false) return true;
    return false;
  }
  return false;
}

function sendBusNotification(busEvent) {
  var taskLabel = busEvent.taskId || 'unknown';
  var d = busEvent.data || {};

  if (busEvent.type === EVENT_TYPES.CHECKLIST_REVIEWED) {
    var fields = [
      '**任务：** ' + taskLabel,
      (d.result ? '**结论：** ' + String(d.result) : null),
      (d.summary ? '**摘要：** ' + String(d.summary) : null),
    ].filter(Boolean);
    sendWebhookCard('✅ Checklist 审核完成: ' + taskLabel, 'green', fields);
    return true;
  }

  if (busEvent.type === EVENT_TYPES.VERIFY_RESULT) {
    var fields2 = [
      '**任务：** ' + taskLabel,
      (d.status ? '**状态：** ' + String(d.status) : (d.result ? '**结果：** ' + String(d.result) : null)),
      (d.summary ? '**摘要：** ' + String(d.summary) : null),
      (d.error ? '**错误：** ' + String(d.error).slice(0, 500) : null),
    ].filter(Boolean);
    sendWebhookCard('🚨 验证失败: ' + taskLabel, 'red', fields2);
    return true;
  }

  if (busEvent.type === EVENT_TYPES.TASK_COMPLETED) {
    var fields3 = [
      '**任务：** ' + taskLabel,
      (d.title ? '**标题：** ' + String(d.title) : null),
      (d.duration_ms ? '**耗时：** ' + formatDuration(Number(d.duration_ms)) : null),
      (d.cost_usd ? '**费用：** $' + Number(d.cost_usd).toFixed(2) : null),
      (d.summary ? '**摘要：** ' + String(d.summary) : null),
    ].filter(Boolean);
    sendWebhookCard('✅ 任务完成: ' + taskLabel, 'green', fields3);
    return true;
  }

  return false;
}

async function handleBusEvent(busEvent) {
  // 1) 持久化到 server/events.log（JSONL）
  appendJsonl(BUS_EVENT_LOG, busEvent);

  // 2) 广播给所有 WebSocket 连接
  broadcastWs(busEvent);

  // 3) 按规则触发飞书通知（可选）
  var notified = false;
  if (shouldNotify(busEvent)) {
    try {
      notified = sendBusNotification(busEvent);
      if (notified) {
        // 额外广播一个 notify.send 事件（不再触发通知规则）
        var notifyEvent = {
          type: EVENT_TYPES.NOTIFY_SEND,
          taskId: busEvent.taskId,
          data: { channel: 'feishu', for: busEvent.type },
          timestamp: Date.now(),
        };
        appendJsonl(BUS_EVENT_LOG, notifyEvent);
        broadcastWs(notifyEvent);
      }
    } catch (e) {
      console.error('[notify] Failed to send notification:', e.message);
    }
  }

  // 让 /events 也能看到 event bus 事件（不影响旧 EVENT_LOG）
  state.eventCount++;
  state.lastEventTime = new Date().toISOString();
  state.events.unshift(busEvent);
  if (state.events.length > 50) state.events.pop();

  // 4) Agent 通信相关后处理（additive，确保不影响原流程）
  try {
    await postProcessAgentBusEvent(busEvent);
  } catch (e) {
    console.error('[agent] postProcess error:', e && e.message ? e.message : e);
  }

  return { notified: notified };
}

/**
 * Agent 通信：处理与 agent 注册/依赖通知/冲突通知相关的 bus 事件。
 * @param {{type: string, taskId?: string, data?: any, timestamp: number}} busEvent
 */
async function postProcessAgentBusEvent(busEvent) {
  if (!busEvent || typeof busEvent !== 'object') return;
  const type = String(busEvent.type || '');
  if (!type) return;

  // batch-runner 单步完成：触发依赖通知
  if (type === EVENT_TYPES.STEP_COMPLETED || type === 'step.completed') {
    const d = asObject(busEvent.data);
    const status = asNonEmptyString(d.status) || '';
    if (status !== 'completed') return;

    const todoId = asNonEmptyString(d.todoId) || asNonEmptyString(busEvent.taskId);
    const batchDir = asNonEmptyString(d.batchDir);
    if (!todoId || !batchDir) return;
    await notifyTodoDependents(todoId, batchDir);
    return;
  }

  // file-lock 冲突事件：触发冲突消息
  if (type === AGENT_EVENT_TYPES.CONFLICT_DETECTED) {
    const d = asObject(busEvent.data);
    const requester = asNonEmptyString(d.requester) || asNonEmptyString(busEvent.taskId);
    const holder = asNonEmptyString(d.holder);
    const file = asNonEmptyString(d.file);
    if (!requester || !holder || !file) return;
    notifyLockConflict(requester, holder, file, d);
    return;
  }
}

/**
 * 从 batchDir 加载依赖图（读取 batchDir/todos.json）。
 * @param {string} batchDir
 * @returns {{depsByTodo: Map<string,string[]>, reverseByTodo: Map<string,string[]>} | null}
 */
function loadBatchDepGraph(batchDir) {
  if (!batchDir) return null;
  const cached = state.batchDepGraphCache.get(batchDir);
  if (cached && cached.loadedAt && (Date.now() - cached.loadedAt) < 60 * 1000) {
    return cached;
  }

  const todosPath = path.join(batchDir, 'todos.json');
  if (!fs.existsSync(todosPath)) return null;

  try {
    const raw = fs.readFileSync(todosPath, 'utf-8');
    const parsed = JSON.parse(raw || '{}');
    const todos = Array.isArray(parsed.todos) ? parsed.todos : [];

    const depsByTodo = new Map();
    const reverseByTodo = new Map();

    todos.forEach(function(t) {
      const id = asNonEmptyString(t && t.id);
      if (!id) return;
      const deps = Array.isArray(t.deps) ? t.deps : Array.isArray(t.dependsOn) ? t.dependsOn : [];
      const depIds = deps.filter(function(x) { return typeof x === 'string' && x.trim(); }).map(function(x) { return x.trim(); });
      depsByTodo.set(id, depIds);
      depIds.forEach(function(dep) {
        const r = reverseByTodo.get(dep) || [];
        r.push(id);
        reverseByTodo.set(dep, r);
      });
    });

    const graph = { loadedAt: Date.now(), depsByTodo: depsByTodo, reverseByTodo: reverseByTodo };
    state.batchDepGraphCache.set(batchDir, graph);
    return graph;
  } catch (e) {
    console.error('[agent] Failed to load batch deps:', batchDir, e.message);
    return null;
  }
}

/**
 * 读取 batchDir/progress.json 获取 todo 状态。
 * @param {string} batchDir
 * @returns {Record<string, {status?: string, exit_code?: number}>}
 */
function readBatchProgress(batchDir) {
  const p = path.join(batchDir, 'progress.json');
  if (!fs.existsSync(p)) return {};
  try {
    const raw = fs.readFileSync(p, 'utf-8');
    const parsed = JSON.parse(raw || '{}');
    const todos = asObject(parsed.todos);
    return todos;
  } catch {
    return {};
  }
}

/**
 * 当某个 todo 完成时，通知其所有依赖它的 todo 对应 agent。
 * - 总是发送 dependency_done 给所有直接 dependents
 * - 若某 dependent 的全部依赖已满足，则额外广播 dependency.ready
 * @param {string} completedTodoId
 * @param {string} batchDir
 */
async function notifyTodoDependents(completedTodoId, batchDir) {
  const graph = loadBatchDepGraph(batchDir);
  if (!graph) return;

  const dependents = graph.reverseByTodo.get(completedTodoId) || [];
  if (!dependents.length) return;

  const progressTodos = readBatchProgress(batchDir);
  dependents.forEach(function(depTodoId) {
    const agentIds = findAgentsByTaskId(depTodoId);
    const msgData = {
      dependencyId: completedTodoId,
      todoId: depTodoId,
      batchDir: batchDir,
      batchId: path.basename(batchDir),
    };

    // 是否 ready（全部依赖 completed）
    const deps = graph.depsByTodo.get(depTodoId) || [];
    const remaining = deps.filter(function(d) {
      const st = progressTodos && progressTodos[d] ? String(progressTodos[d].status || '') : '';
      return st !== 'completed';
    });
    const ready = remaining.length === 0;
    msgData.ready = ready;
    msgData.remainingDeps = remaining;

    if (!agentIds.length) {
      // 没有 agent 注册：先暂存，等 agent register(taskId=depTodoId) 后再投递
      stashMessageByTaskId(depTodoId, { from: completedTodoId, to: depTodoId, type: AGENT_MESSAGE_TYPES.DEP_DONE, data: msgData });
      return;
    }

    agentIds.forEach(function(agentId) {
      enqueueAgentMessage({ from: completedTodoId, to: agentId, type: AGENT_MESSAGE_TYPES.DEP_DONE, data: msgData });
    });

    if (ready) {
      try {
        handleBusEvent({
          type: AGENT_EVENT_TYPES.DEPENDENCY_READY,
          taskId: depTodoId,
          data: { todoId: depTodoId, completedDependency: completedTodoId, batchDir: batchDir },
          timestamp: Date.now(),
        });
      } catch {
        // ignore
      }
    }
  });
}

/**
 * 当 file-lock 产生冲突时，通知 requester 与 holder。
 * @param {string} requesterAgentId
 * @param {string} holderAgentId
 * @param {string} filePath
 * @param {Record<string, any>} extra
 */
function notifyLockConflict(requesterAgentId, holderAgentId, filePath, extra) {
  const data = Object.assign({ file: filePath, requester: requesterAgentId, holder: holderAgentId }, extra || {});
  enqueueAgentMessage({ from: 'file-lock', to: requesterAgentId, type: AGENT_MESSAGE_TYPES.CONFLICT, data: data });
  enqueueAgentMessage({ from: 'file-lock', to: holderAgentId, type: AGENT_MESSAGE_TYPES.CONFLICT, data: data });
}

// 文件去重（debounce 3 秒）
const recentlyProcessed = new Set();

function isRecentlyProcessed(filename) {
  if (recentlyProcessed.has(filename)) return true;
  recentlyProcessed.add(filename);
  setTimeout(() => recentlyProcessed.delete(filename), 3000);
  return false;
}

// 事件日志
function logEvent(event) {
  state.eventCount++;
  state.lastEventTime = new Date().toISOString();
  state.events.unshift(event);
  if (state.events.length > 50) state.events.pop();

  // 写入 JSONL
  try {
    fs.appendFileSync(EVENT_LOG, JSON.stringify(event) + '\n');
  } catch (e) {
    console.error('[log] Failed to write event log:', e.message);
  }
}

// 死信队列
function appendDeadletter(entry) {
  try {
    fs.appendFileSync(DEADLETTER_LOG, JSON.stringify(entry) + '\n');
  } catch (e) {
    console.error('[deadletter] Failed to write:', e.message);
  }
}

// ========== Opus 执行记录 ==========
function startOpusExecution(taskId, execId) {
  state.opusExecutions.set(execId, {
    task_id: taskId,
    start_time: Date.now()
  });
  console.log('[opus] Started execution:', execId, 'for task:', taskId);
}

function completeOpusExecution(execId, success, result) {
  const execInfo = state.opusExecutions.get(execId);
  if (!execInfo) {
    console.log('[opus] No execution info for:', execId);
    return;
  }

  const durationMs = Date.now() - execInfo.start_time;
  const doneData = {
    type: 'result',
    subtype: success ? 'success' : 'error',
    task_id: execInfo.task_id,
    exec_id: execId,
    executor: 'opus',
    model: 'claude-opus-4-6',
    session_name: 'direct-' + execId,
    duration_ms: durationMs,
    num_turns: result?.turns || 0,
    total_cost_usd: result?.cost_usd || 0,
    result: result?.summary || (success ? 'Opus execution completed' : 'Opus execution failed'),
    is_error: !success,
    timestamp: new Date().toISOString()
  };

  const donePath = path.join(TMP_DIR, 'task-done-direct-' + execId + '.json');
  try {
    fs.writeFileSync(donePath, JSON.stringify(doneData, null, 2));
    console.log('[opus] Wrote task-done JSON:', donePath);
  } catch (e) {
    console.error('[opus] Failed to write task-done JSON:', e.message);
  }

  state.opusExecutions.delete(execId);
}

// 发送飞书卡片通知到后端管理群
// 获取飞书 tenant_access_token（带缓存）
function getTenantToken(callback) {
  var now = Date.now();
  if (_tenantTokenCache.token && _tenantTokenCache.expiresAt > now + 60000) {
    return callback(null, _tenantTokenCache.token);
  }
  var https = require('https');
  var body = JSON.stringify({ app_id: FEISHU_APP_ID, app_secret: FEISHU_APP_SECRET });
  var req = https.request({
    hostname: 'open.feishu.cn',
    path: '/open-apis/auth/v3/tenant_access_token/internal',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
  }, function(res) {
    var data = '';
    res.on('data', function(c) { data += c; });
    res.on('end', function() {
      try {
        var r = JSON.parse(data);
        if (r.tenant_access_token) {
          _tenantTokenCache.token = r.tenant_access_token;
          _tenantTokenCache.expiresAt = now + (r.expire || 7200) * 1000;
          callback(null, r.tenant_access_token);
        } else {
          callback(new Error('No token: ' + data));
        }
      } catch(e) { callback(e); }
    });
  });
  req.on('error', callback);
  req.write(body);
  req.end();
}

// 通过 IM API 发送飞书卡片到 Kola管理后台群
function sendWebhookCard(title, template, fields) {
  var elements = [];
  for (var i = 0; i < fields.length; i++) {
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: fields[i] }
    });
  }
  var card = {
    header: { title: { tag: 'plain_text', content: title }, template: template },
    elements: elements
  };

  getTenantToken(function(err, token) {
    if (err) {
      console.error('[notify] Failed to get token:', err.message);
      return;
    }
    var payload = JSON.stringify({
      receive_id: NOTIFY_CHAT_ID,
      msg_type: 'interactive',
      content: JSON.stringify(card)
    });
    var https = require('https');
    var req = https.request({
      hostname: 'open.feishu.cn',
      path: '/open-apis/im/v1/messages?receive_id_type=chat_id',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
        'Content-Length': Buffer.byteLength(payload)
      }
    }, function(res) {
      var data = '';
      res.on('data', function(c) { data += c; });
      res.on('end', function() {
        try {
          var r = JSON.parse(data);
          if (r.code === 0) {
            console.log('[notify] Card sent to ' + NOTIFY_CHAT_ID + ': ' + title);
          } else {
            console.error('[notify] IM API error:', r.code, r.msg);
          }
        } catch(e) {
          console.log('[notify] Card sent (' + res.statusCode + '): ' + title);
        }
      });
    });
    req.on('error', function(e) {
      console.error('[notify] Failed to send card:', e.message);
    });
    req.write(payload);
    req.end();
  });
}

// 格式化耗时
function formatDuration(ms) {
  if (!ms) return 'N/A';
  var sec = Math.floor(ms / 1000);
  if (sec < 60) return sec + '秒';
  var min = Math.floor(sec / 60);
  sec = sec % 60;
  if (min < 60) return min + '分' + sec + '秒';
  var hr = Math.floor(min / 60);
  min = min % 60;
  return hr + '时' + min + '分';
}

// 执行脚本
function execScript(scriptName, args) {
  return new Promise((resolve) => {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    execFile('bash', [scriptPath].concat(args || []), { timeout: 30000 }, (err, stdout, stderr) => {
      if (err) {
        console.error('[action] ' + scriptName + ' failed:', err.message);
        appendDeadletter({
          script: scriptName,
          args: args,
          error: err.message,
          time: new Date().toISOString(),
        });
        resolve(false);
      } else {
        console.log('[action] ' + scriptName + ' OK');
        if (stdout) console.log('[action] stdout: ' + stdout.trim());
        resolve(true);
      }
    });
  });
}

// 从 task-done JSON 提取结果数据
function extractResultData(data) {
  const result = {
    duration_ms: data.duration_ms || data.duration,
    cost_usd: data.cost_usd || data.cost,
    turns: data.turns,
    exit_code: data.exit_code,
    error: data.error || data.payload?.error,
    steps: []
  };

  // 尝试从 result 字段解析步骤
  if (data.result && typeof data.result === 'string') {
    // 解析 result 中的文件列表（如果有）
    try {
      const lines = data.result.split('\n');
      for (const line of lines) {
        if (line.includes('created') || line.includes('modified') || line.includes('✓')) {
          result.steps.push({
            name: line.trim(),
            state: 'completed'
          });
        }
      }
    } catch (e) {
      // 忽略解析错误
    }
  }

  // 如果 payload 中有 steps
  if (data.payload && data.payload.steps) {
    result.steps = data.payload.steps;
  }

  return result;
}

// 事件处理
async function handleEvent(event) {
  console.log('[event] ' + event.type + ' from ' + (event.source || 'internal') + ': ' + (event.task_id || event.session || '-'));

  logEvent(event);

  var actions = [];

  // Coco/OpenSpec 执行完成回调
  if (event.type === 'execution.complete') {
    console.log('[event] Execution complete:', event.task_id + '/' + event.execution_id, 'success=' + event.success);
    if (scheduler && event.task_id && event.execution_id) {
      var resultData = {
        exit_code: event.exit_code,
        diff_stat: event.diff_stat,
        duration_ms: event.duration_ms,
        cost_usd: event.cost_usd,
      };
      var result = scheduler.handleExecutionComplete(event.task_id, event.execution_id, event.success, resultData);
      console.log('[scheduler] handleExecutionComplete result:', JSON.stringify(result));
      
      // 同步到 Hub
      syncTasksToHub();
    }
    return;
  }

  if (event.type === 'task_completed') {
    // 任务显示名（从 payload 取，最准确）
    var displayName = (event.payload && event.payload.task_title) || event.task_id || event.session || '未知任务';

    // 调度器处理：从 session 匹配到 execution 并更新状态
    if (scheduler && event.session) {
      var taskExec = scheduler.findTaskBySession(event.session);
      if (taskExec) {
        console.log('[scheduler] Found execution for session:', event.session, '->', taskExec.taskId + '/' + taskExec.executionId);

        // 提取结果数据
        var resultData = extractResultData(event.payload || {});

        var result = scheduler.handleExecutionComplete(taskExec.taskId, taskExec.executionId, true, resultData);
        console.log('[scheduler] handleExecutionComplete result:', result);
      }
    }

    // 1. 更新 TASK.md（只在有有效 task_id 时）
    if (event.task_id) {
      actions.push(execScript('update-task.sh', [event.task_id, 'done']));
    }
    // 2. 刷新 collector
    actions.push(execScript('refresh-stats.sh'));
    // 3. 飞书卡片通知到后端管理群
    var p = event.payload || {};
    var cardFields = [
      '**任务名称：** ' + displayName,
    ];
    // 只显示有值的字段
    var metaLine = '**来源：** ' + event.source;
    if (p.duration_ms) metaLine += '  |  **耗时：** ' + formatDuration(p.duration_ms);
    if (p.cost_usd) metaLine += '  |  **费用：** $' + Number(p.cost_usd).toFixed(2);
    if (p.turns) metaLine += '  |  **轮次：** ' + p.turns;
    cardFields.push(metaLine);
    if (p.project) {
      var projName = p.project.split('/').pop();
      cardFields.push('**项目：** `' + projName + '`' + (event.session ? '  |  **Session：** `' + event.session + '`' : ''));
    }
    // 解析结果：把 Conductor Report 和正文分开
    if (p.result && typeof p.result === 'string') {
      // 提取正文（Conductor Report 之前的部分）
      var resultText = p.result;
      var conductorIdx = resultText.indexOf('[Conductor Report]');
      var summary = conductorIdx > 0 ? resultText.substring(0, conductorIdx).trim() : resultText;
      // 只保留前 3 行作为摘要
      var summaryLines = summary.split('\n').filter(function(l) { return l.trim(); }).slice(0, 3);
      if (summaryLines.length > 0) {
        cardFields.push('**做了什么：**\n' + summaryLines.join('\n'));
      }

      // 解析 Conductor Report
      if (conductorIdx >= 0) {
        var reportText = resultText.substring(conductorIdx);
        var rounds = (reportText.match(/rounds:\s*(\d+)/) || [])[1] || '?';
        var gate = (reportText.match(/gate:\s*(\w+)/) || [])[1] || '?';
        var filesMatch = reportText.match(/Files modified:\s*(.+)/);
        var fileCount = filesMatch ? filesMatch[1].split(',').length : 0;
        // Skills 中文翻译
        var skillNames = {
          'systematic-debugging': '系统化调试',
          'verification-before-completion': '完成前验证',
          'test-driven-development': '测试驱动开发',
          'writing-plans': '方案规划',
          'executing-plans': '方案执行',
          'subagent-driven-development': '子agent协作',
          'brainstorming': '头脑风暴',
          'code-reviewer': '代码审查',
          'eval-code-quality': '代码质量评估',
          'eval-ui-ux': 'UI/UX评估',
          'eval-integration': '集成测试评估',
          'eval-business-logic': '业务逻辑评估',
          'root-cause-tracing': '根因追踪',
          'defense-in-depth': '纵深防御',
          'conductor-orchestrator': '编排调度',
          'parallel-dispatch': '并行执行',
          'when-stuck': '卡住时决策',
          'finishing-a-development-branch': '分支收尾',
        };
        var skillsMatch = reportText.match(/Skills used:\s*(.+)/);
        var skillsLine = '';
        if (skillsMatch) {
          var skills = skillsMatch[1].split(/[,，]/).map(function(s) { return s.trim(); });
          var translated = skills.map(function(s) { var cn = skillNames[s]; return cn ? cn + '(' + s + ')' : s; });
          skillsLine = translated.join('、');
        }
        cardFields.push('🎯 **质量检查：** ' + (gate === 'PASS' ? '✅ 通过' : '❌ 未通过') +
          '  |  **评估轮次：** ' + rounds + ' 轮' +
          (fileCount > 0 ? '  |  **修改文件：** ' + fileCount + ' 个' : ''));
        if (skillsLine) {
          cardFields.push('🧠 **使用的 Skills：** ' + skillsLine);
        }
      } else {
        cardFields.push('⚠️ **Conductor：** 未检测到使用');
      }
    } else {
      cardFields.push('⚠️ **Conductor：** 未检测到使用');
    }
    // 添加前端链接
    if (event.task_id) {
      cardFields.push('📊 **详情：** [查看任务详情](http://10.37.104.227:3000/dash/tasks/?task=' + event.task_id + ')');
    }
    sendWebhookCard('✅ 任务完成: ' + displayName, 'green', cardFields);
    // 4. 唤醒 CEO — 已废弃，通知统一走 sendWebhookCard
    // 记录 Opus 执行开始（用于验收）
    var opusExecId = (event.task_id || event.session || 'unknown') + '-verify-' + Date.now();
    startOpusExecution(event.task_id || event.session || 'unknown', opusExecId);
  }

  if (event.type === 'task_failed') {
    // 任务显示名
    var displayName = (event.payload && event.payload.task_title) || event.task_id || event.session || '未知任务';

    // 调度器处理：从 session 匹配到 execution 并更新状态
    if (scheduler && event.session) {
      var taskExec = scheduler.findTaskBySession(event.session);
      if (taskExec) {
        console.log('[scheduler] Found execution for session (failed):', event.session, '->', taskExec.taskId + '/' + taskExec.executionId);

        var resultData = extractResultData(event.payload || {});

        var result = scheduler.handleExecutionComplete(taskExec.taskId, taskExec.executionId, false, resultData);
        console.log('[scheduler] handleExecutionComplete result:', result);
      }
    }

    var errorStr = (event.payload && event.payload.error) || (event.payload && event.payload.result) || 'unknown';
    if (typeof errorStr === 'string' && errorStr.length > 300) errorStr = errorStr.substring(0, 300) + '...';
    // 飞书卡片通知
    var p = event.payload || {};
    var failFields = [
      '**任务名称：** ' + displayName,
    ];
    var failMeta = '**来源：** ' + event.source;
    if (p.duration_ms) failMeta += '  |  **耗时：** ' + formatDuration(p.duration_ms);
    if (p.cost_usd) failMeta += '  |  **费用：** $' + Number(p.cost_usd).toFixed(2);
    if (p.turns) failMeta += '  |  **轮次：** ' + p.turns;
    failFields.push(failMeta);
    if (p.project) {
      var projName = p.project.split('/').pop();
      failFields.push('**项目：** `' + projName + '`' + (event.session ? '  |  **Session：** `' + event.session + '`' : ''));
    }
    if (errorStr && errorStr !== 'unknown') failFields.push('**错误信息：**\n' + errorStr);
    sendWebhookCard('❌ 任务失败: ' + displayName, 'red', failFields);
    actions.push(execScript('refresh-stats.sh'));
    // 唤醒 CEO — 已废弃，通知统一走 sendWebhookCard
    // 记录 Opus 执行开始（用于处理失败）
    var opusExecId = (event.task_id || event.session || 'unknown') + '-handle-fail-' + Date.now();
    startOpusExecution(event.task_id || event.session || 'unknown', opusExecId);
  }

  if (event.type === 'analysis_done') {
    actions.push(execScript('refresh-stats.sh'));
    // 唤醒 CEO — 已废弃，通知统一走 sendWebhookCard
  }

  if (event.type === 'screen_exit') {
    // notify.sh 已废弃，Screen 异常用 sendWebhookCard
    sendWebhookCard('⚠️ Screen 异常退出: ' + event.session, 'orange', ['**Session：** ' + event.session]);
  }

  // 并行执行所有动作
  await Promise.allSettled(actions);
}

// 从 session 名解析 task_id
function parseTaskIdFromSession(session) {
  if (!session) return null;
  // 格式 1: direct-1771987781 → 纯时间戳（10+位数字），无法提取 task_id
  if (/^direct-\d{8,}$/.test(session)) return null;
  // 格式 2: painradar-batch-0219-xxx → 取到 MMDD 部分
  var match = session.match(/^([a-z][a-z0-9-]*-(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))/);
  if (match) return match[1];
  // 格式 3: 其他有意义的名字，原样返回
  return session;
}

// 处理 task-done 文件
async function processTaskDoneFile(filepath) {
  var filename = path.basename(filepath);

  if (isRecentlyProcessed(filename)) {
    console.log('[watch] Skipping duplicate: ' + filename);
    return;
  }

  console.log('[watch] Processing: ' + filename);

  try {
    var content = fs.readFileSync(filepath, 'utf-8');
    var data = JSON.parse(content);

    // 提取 task_id（优先级：JSON 显式字段 > task 字段 > session 名解析）
    var taskId = data.task_id || parseTaskIdFromSession(data.session);
    // 任务显示名（优先级：task_title > task 字段 > task_id > session 名 > project 名）
    var projectName = data.project ? data.project.split('/').pop() : '';
    var taskDisplayName = data.task_title || data.task || taskId || data.session || projectName || '未知任务';

    // 判断成功/失败（兼容多种字段和格式）
    var isSuccess = data.status === 'success' || data.status === 'complete' || data.status === 'completed' || data.status === 'done'
                    || data.subtype === 'success' || data.exit_code === 0;
    var isError = data.status === 'error' || data.status === 'failed' || data.subtype === 'error' || data.is_error === true;
    // 如果明确标记为错误则失败，否则按成功判断
    var eventType = isError ? 'task_failed' : (isSuccess ? 'task_completed' : 'task_failed');

    // 构建事件
    var event = {
      type: eventType,
      source: data.type || 'subagent',
      task_id: taskId,
      session: data.session,
      timestamp: data.timestamp || new Date().toISOString(),
      payload: {
        task_title: taskDisplayName,
        exit_code: data.exit_code,
        project: data.project,
        duration: data.duration,
        duration_ms: data.duration_ms,
        cost_usd: data.total_cost_usd || data.cost_usd,
        turns: data.num_turns || data.turns,
        steps: data.steps,
        error: data.error,
        result: data.result
      },
    };

    await handleEvent(event);

    // 移动到归档目录
    if (!fs.existsSync(ARCHIVE_DIR)) {
      fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    }
    var archivePath = path.join(ARCHIVE_DIR, filename);
    fs.renameSync(filepath, archivePath);
    console.log('[watch] Archived: ' + filename);

  } catch (e) {
    console.error('[watch] Error processing ' + filename + ':', e.message);
    appendDeadletter({
      file: filename,
      error: e.message,
      time: new Date().toISOString(),
    });
  }
}

// 扫描积压文件
async function scanBacklog() {
  console.log('[startup] Scanning for backlog files...');
  try {
    var files = fs.readdirSync(TMP_DIR)
      .filter(function(f) { return TASK_DONE_PATTERN.test(f); })
      .map(function(f) { return path.join(TMP_DIR, f); });

    if (files.length === 0) {
      console.log('[startup] No backlog files found');
      return;
    }

    console.log('[startup] Found ' + files.length + ' backlog files');
    for (var i = 0; i < files.length; i++) {
      await processTaskDoneFile(files[i]);
    }
  } catch (e) {
    console.error('[startup] Error scanning backlog:', e.message);
  }
}

// Screen 监控
var lastSessions = new Set();

function parseScreenList(output) {
  var sessions = new Set();
  var lines = output.split('\n');
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var match = line.match(/^\s*\d+\.\s*(\S+)/);
    if (match) {
      sessions.add(match[1]);
    }
  }
  return sessions;
}

// 检查事件日志中是否有某 session 的完成/失败记录
function hasEventForSession(session) {
  // 1. 先检查内存中的最近 50 事件（最快）
  var memMatch = state.events.some(function(e) {
    return (e.type === 'task_completed' || e.type === 'task_failed') &&
      (e.session === session || (e.task_id && session.includes(e.task_id)));
  });
  if (memMatch) return true;

  // 2. 再检查持久化事件日志（兜底）
  try {
    if (fs.existsSync(EVENT_LOG)) {
      var lines = fs.readFileSync(EVENT_LOG, 'utf-8').split('\n').filter(Boolean);
      // 只查最近 200 条，避免大文件性能问题
      var recent = lines.slice(-200);
      return recent.some(function(line) {
        try {
          var e = JSON.parse(line);
          return (e.type === 'task_completed' || e.type === 'task_failed') &&
            (e.session === session || (e.task_id && session.includes(e.task_id)));
        } catch (e2) { return false; }
      });
    }
  } catch (e) {
    console.error('[screen] Error reading event log:', e.message);
  }
  return false;
}

// 获取任务的 executions（向后兼容 phases）
function getExecutions(task) {
  return task.executions || task.phases || [];
}

async function checkScreenSessions() {
  try {
    var output = execSync('screen -ls 2>/dev/null || echo ""', { encoding: 'utf-8' });
    var currentSessions = parseScreenList(output);

    // 检测消失的 session
    var disappeared = [];
    lastSessions.forEach(function(session) {
      if (!currentSessions.has(session)) {
        disappeared.push(session);
      }
    });

    if (disappeared.length > 0) {
      // 延迟 15 秒再检查（避免 task-done 归档时序竞争）
      setTimeout(async function() {
        for (var i = 0; i < disappeared.length; i++) {
          var session = disappeared[i];
          console.log('[screen] Session disappeared (delayed check): ' + session);

          // 检查 1: 事件日志（最可靠的证据，不受文件竞争影响）
          if (hasEventForSession(session)) {
            console.log('[screen] ' + session + ' has event record, skipping alert');
            continue;
          }

          // 检查 2: task-done 文件（原始 + 归档目录）
          var escapedSession = session.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          var pattern = new RegExp('task-done-.*' + escapedSession + '.*\\.json$');
          var tmpFiles = fs.readdirSync(TMP_DIR).filter(function(f) { return pattern.test(f); });
          var archiveFiles = fs.existsSync(ARCHIVE_DIR)
            ? fs.readdirSync(ARCHIVE_DIR).filter(function(f) { return pattern.test(f); })
            : [];

          // 检查 3: 死信队列中有这个 session 的处理记录（说明文件曾存在并被处理过）
          var inDeadletter = false;
          try {
            if (fs.existsSync(DEADLETTER_LOG)) {
              var dlContent = fs.readFileSync(DEADLETTER_LOG, 'utf-8');
              inDeadletter = dlContent.includes(session);
            }
          } catch (e) { /* ignore */ }

          // 检查 4: openspec-bg 日志
          var logFile = '/tmp/openspec-bg-logs/' + session + '.log';
          var hasLog = fs.existsSync(logFile);
          var logContent = hasLog ? fs.readFileSync(logFile, 'utf-8').slice(-500) : '';
          var normalExit = logContent.includes('exit code: 0') || logContent.includes('"subtype":"success"');

          var isNormalExit = tmpFiles.length > 0 || archiveFiles.length > 0 || inDeadletter || normalExit;

          if (!isNormalExit) {
            console.log('[screen] ' + session + ' — no evidence of normal exit, alerting');

            // 检查 scheduler 是否有这个 session 对应的 execution
            if (scheduler) {
              var taskExec = scheduler.findTaskBySession(session);
              if (taskExec && taskExec.execution) {
                // 触发超时降级
                scheduler.onExecutionTimeout(taskExec.execution);
              }
            }

            await handleEvent({
              type: 'screen_exit',
              source: 'screen-monitor',
              session: session,
              timestamp: new Date().toISOString(),
            });
          } else {
            var reason = tmpFiles.length > 0 ? 'task-done in /tmp' :
              archiveFiles.length > 0 ? 'task-done in archive' :
              inDeadletter ? 'found in deadletter (was processed)' :
              'log shows normal exit';
            console.log('[screen] ' + session + ' exited normally (' + reason + '), skipping alert');
          }
        }
      }, 15000); // 15 秒延迟
    }

    lastSessions = currentSessions;
  } catch (e) {
    console.error('[screen] Error checking sessions:', e.message);
  }
}

// 文件监听
var watchInterval = null;

function startFileWatcher() {
  // fs.watch 在某些情况下不可靠，用轮询替代（每 2 秒）
  console.log('[watch] Starting file watcher (polling mode)...');

  var lastFiles = new Set();

  watchInterval = setInterval(function() {
    try {
      var files = new Set(
        fs.readdirSync(TMP_DIR)
          .filter(function(f) { return TASK_DONE_PATTERN.test(f); })
      );

      // 检测新文件
      files.forEach(function(file) {
        if (!lastFiles.has(file)) {
          processTaskDoneFile(path.join(TMP_DIR, file));
        }
      });

      lastFiles = files;
    } catch (e) {
      // 忽略
    }
  }, 2000);
}

// HTTP 服务器
var server = http.createServer(async function(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  function send(code, body) {
    res.writeHead(code);
    res.end(JSON.stringify(body, null, 2));
  }

  if (req.method === 'OPTIONS') {
    return send(200, {});
  }

  var url = new URL(req.url, 'http://localhost:' + PORT);

  // ========= Agent 通信 API（additive，不影响现有 /event 等） =========
  // POST /agent/register
  if (req.method === 'POST' && url.pathname === '/agent/register') {
    try {
      const body = await readJsonBody(req);
      const agentId = asNonEmptyString(body.agentId);
      const taskId = asNonEmptyString(body.taskId);
      const pid = body.pid != null ? Number(body.pid) : undefined;
      if (!agentId) return send(400, { error: 'Missing agentId' });
      if (!taskId) return send(400, { error: 'Missing taskId' });

      const now = Date.now();
      const prev = state.agents.get(agentId);
      const agent = {
        agentId: agentId,
        taskId: taskId,
        pid: Number.isFinite(pid) ? pid : (prev && prev.pid ? prev.pid : undefined),
        status: (prev && prev.status) ? prev.status : AGENT_HEARTBEAT_STATUS.IDLE,
        registeredAt: (prev && prev.registeredAt) ? prev.registeredAt : now,
        lastHeartbeatAt: now,
        offlineAt: null,
      };
      state.agents.set(agentId, agent);

      // 将此前暂存的 taskId 消息投递给新注册 agent
      const pending = state.pendingMessagesByTaskId.get(taskId);
      if (Array.isArray(pending) && pending.length) {
        pending.forEach(function(m) {
          enqueueAgentMessage({ from: m.from || 'system', to: agentId, type: m.type || AGENT_MESSAGE_TYPES.DEP_DONE, data: m.data || {} });
        });
        state.pendingMessagesByTaskId.delete(taskId);
      }

      // 广播注册事件
      await handleBusEvent({
        type: AGENT_EVENT_TYPES.AGENT_REGISTERED,
        taskId: taskId,
        data: { agentId: agentId, taskId: taskId, pid: agent.pid },
        timestamp: now,
      });

      // 尝试推送队列消息到 WS
      tryPushAgentQueueToWs(agentId);

      return send(200, { status: 'ok', agent: agent });
    } catch (e) {
      return send(400, { error: e.message });
    }
  }

  // POST /agent/heartbeat
  if (req.method === 'POST' && url.pathname === '/agent/heartbeat') {
    try {
      const body = await readJsonBody(req);
      const agentId = asNonEmptyString(body.agentId);
      const status = asNonEmptyString(body.status);
      if (!agentId) return send(400, { error: 'Missing agentId' });
      if (![AGENT_HEARTBEAT_STATUS.RUNNING, AGENT_HEARTBEAT_STATUS.IDLE, AGENT_HEARTBEAT_STATUS.WAITING].includes(status)) {
        return send(400, { error: 'Invalid status' });
      }
      const now = Date.now();
      const prev = state.agents.get(agentId);
      if (!prev) {
        // 允许未 register 的 heartbeat：创建最小记录（taskId 为空）
        state.agents.set(agentId, {
          agentId: agentId,
          taskId: '',
          pid: undefined,
          status: status,
          registeredAt: now,
          lastHeartbeatAt: now,
          offlineAt: null,
        });
      } else {
        prev.status = status;
        prev.lastHeartbeatAt = now;
        prev.offlineAt = null;
      }
      return send(200, { status: 'ok', agentId: agentId, ts: now });
    } catch (e) {
      return send(400, { error: e.message });
    }
  }

  // POST /agent/message
  if (req.method === 'POST' && url.pathname === '/agent/message') {
    try {
      const body = await readJsonBody(req);
      const from = asNonEmptyString(body.from);
      const to = asNonEmptyString(body.to);
      const type = asNonEmptyString(body.type);
      const data = body.data != null ? body.data : {};
      if (!from) return send(400, { error: 'Missing from' });
      if (!to) return send(400, { error: 'Missing to' });
      if (![AGENT_MESSAGE_TYPES.DEP_DONE, AGENT_MESSAGE_TYPES.CONFLICT, AGENT_MESSAGE_TYPES.HANDOFF].includes(type)) {
        return send(400, { error: 'Invalid type' });
      }
      if (data != null && typeof data !== 'object') {
        return send(400, { error: 'Invalid data (must be object)' });
      }
      const msg = enqueueAgentMessage({ from: from, to: to, type: type, data: data || {} });
      return send(200, { status: 'ok', message: msg });
    } catch (e) {
      return send(400, { error: e.message });
    }
  }

  // GET /agent/messages?agentId=xxx
  if (req.method === 'GET' && url.pathname === '/agent/messages') {
    const agentId = asNonEmptyString(url.searchParams.get('agentId'));
    if (!agentId) return send(400, { error: 'Missing agentId' });
    const messages = drainAgentMessages(agentId);
    return send(200, { agentId: agentId, count: messages.length, messages: messages });
  }

  // GET /agent/status
  if (req.method === 'GET' && url.pathname === '/agent/status') {
    markOfflineAgents();
    const now = Date.now();
    const agents = [];
    state.agents.forEach(function(a) {
      if (!a) return;
      const last = typeof a.lastHeartbeatAt === 'number' ? a.lastHeartbeatAt : 0;
      const online = !a.offlineAt && (now - last) <= AGENT_HEARTBEAT_TIMEOUT_MS;
      agents.push({
        agentId: a.agentId,
        taskId: a.taskId,
        pid: a.pid,
        status: a.status,
        online: online,
        registeredAt: a.registeredAt,
        lastHeartbeatAt: a.lastHeartbeatAt,
        offlineAt: a.offlineAt,
      });
    });
    agents.sort(function(x, y) {
      return String(x.agentId).localeCompare(String(y.agentId));
    });
    return send(200, {
      now: now,
      heartbeatTimeoutMs: AGENT_HEARTBEAT_TIMEOUT_MS,
      agents: agents,
    });
  }

  // POST /event - 接收内部推送事件
  if (req.method === 'POST' && url.pathname === '/event') {
    try {
      var raw = await readJsonBody(req);

      // 兼容旧格式：不破坏已有 /event 调用方
      if (isLegacyEvent(raw)) {
        raw.timestamp = raw.timestamp || new Date().toISOString();
        await handleEvent(raw);
        return send(200, { status: 'ok', mode: 'legacy', event: raw });
      }

      // Event Bus 标准格式：{ type, taskId?, data?, timestamp? }
      var busEvent = normalizeBusEvent(raw);
      var result = await handleBusEvent(busEvent);
      return send(200, { status: 'ok', mode: 'event-bus', event: busEvent, notified: result.notified });
    } catch (e) {
      return send(400, { error: e.message });
    }
    return;
  }

  // GET /status - 返回 daemon 状态
  if (req.method === 'GET' && url.pathname === '/status') {
    var throttleStatus = scheduler ? scheduler.getThrottleStatus() : null;
    return send(200, {
      status: 'running',
      uptime: Math.floor((Date.now() - state.startTime) / 1000),
      uptimeHuman: formatUptime(Date.now() - state.startTime),
      eventCount: state.eventCount,
      lastEventTime: state.lastEventTime,
      watchedDir: TMP_DIR,
      archiveDir: ARCHIVE_DIR,
      schedulerLoaded: scheduler !== null,
      throttleStatus: throttleStatus
    });
  }

  // GET /events - 返回最近 50 个事件
  if (req.method === 'GET' && url.pathname === '/events') {
    return send(200, {
      count: state.events.length,
      events: state.events,
    });
  }

  // GET /queue - 返回队列摘要（调度器）
  if (req.method === 'GET' && url.pathname === '/queue') {
    if (!scheduler) {
      return send(503, { error: 'Scheduler not loaded' });
    }
    try {
      var summary = scheduler.getQueueSummary();
      return send(200, summary);
    } catch (e) {
      return send(500, { error: e.message });
    }
  }

  // POST /schedule - 手动触发一次调度
  if (req.method === 'POST' && url.pathname === '/schedule') {
    if (!scheduler) {
      return send(503, { error: 'Scheduler not loaded' });
    }
    try {
      var scheduleResult = scheduler.scheduleNext();
      return send(200, { status: 'ok', result: scheduleResult });
    } catch (e) {
      return send(500, { error: e.message });
    }
  }

  // POST /block - 标记任务卡住
  if (req.method === 'POST' && url.pathname === '/block') {
    if (!scheduler) {
      return send(503, { error: 'Scheduler not loaded' });
    }
    var body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', function() {
      try {
        var data = JSON.parse(body);
        if (!data.task_id) {
          return send(400, { error: 'Missing task_id' });
        }
        var blockResult = scheduler.handleBlock(data.task_id, data.reason || 'manual');
        return send(200, { status: 'ok', result: blockResult });
      } catch (e) {
        return send(500, { error: e.message });
      }
    });
    return;
  }

  // POST /approve - 确认 proposal
  if (req.method === 'POST' && url.pathname === '/approve') {
    var body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', async function() {
      try {
        var data = JSON.parse(body);
        if (!data.task_id) {
          return send(400, { error: 'Missing task_id' });
        }

        // 调用 approve-task.sh approve
        var approveResult = await execScript('approve-task.sh', ['approve', data.task_id]);

        if (approveResult) {
          // 确认后触发调度（可能立即启动执行）
          if (scheduler) {
            scheduler.scheduleNext();
          }
          return send(200, { status: 'approved', task_id: data.task_id });
        } else {
          return send(500, { error: 'approve-task.sh failed' });
        }
      } catch (e) {
        return send(500, { error: e.message });
      }
    });
    return;
  }

  // POST /reject or /reject-proposal - 拒绝 proposal
  if (req.method === 'POST' && (url.pathname === '/reject' || url.pathname === '/reject-proposal')) {
    var body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', async function() {
      try {
        var data = JSON.parse(body);
        if (!data.task_id) {
          return send(400, { error: 'Missing task_id' });
        }

        var reason = data.reason || '';

        // 调用 approve-task.sh reject
        var rejectResult = await execScript('approve-task.sh', ['reject', data.task_id, reason]);

        if (rejectResult) {
          return send(200, { status: 'rejected', task_id: data.task_id, reason: reason });
        } else {
          return send(500, { error: 'approve-task.sh reject failed' });
        }
      } catch (e) {
        return send(500, { error: e.message });
      }
    });
    return;
  }

  // POST /approve-proposal - 搞钱大王确认方案+case（L2-1 完成后）
  if (req.method === 'POST' && url.pathname === '/approve-proposal') {
    var body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', async function() {
      try {
        var data = JSON.parse(body);
        if (!data.task_id) {
          return send(400, { error: 'Missing task_id' });
        }

        // 调用 approve-task.sh approve
        var approveResult = await execScript('approve-task.sh', ['approve', data.task_id]);

        if (approveResult) {
          // 确认后触发调度（可能立即启动 L2-2）
          if (scheduler) {
            scheduler.scheduleNext();
          }
          return send(200, { status: 'proposal-approved', task_id: data.task_id });
        } else {
          return send(500, { error: 'approve-task.sh failed' });
        }
      } catch (e) {
        return send(500, { error: e.message });
      }
    });
    return;
  }

  // POST /approve-final - 搞钱大王最终确认（L2-4 完成后）
  if (req.method === 'POST' && url.pathname === '/approve-final') {
    var body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', async function() {
      try {
        var data = JSON.parse(body);
        if (!data.task_id) {
          return send(400, { error: 'Missing task_id' });
        }

        if (!scheduler) {
          return send(503, { error: 'Scheduler not loaded' });
        }

        // 调用 scheduler 的最终确认处理
        var result = scheduler.handleFinalApprove(data.task_id);

        if (result.success) {
          // 记录 Opus 执行完成
          var execId = data.task_id + '-final-' + Date.now();
          completeOpusExecution(execId, true, {
            summary: 'Final approval completed for task: ' + data.task_id,
            turns: 1
          });

          // 触发下一任务调度
          scheduler.scheduleNext();
          return send(200, { status: 'final-approved', task_id: data.task_id, state: result.state });
        } else {
          return send(400, result);
        }
      } catch (e) {
        return send(500, { error: e.message });
      }
    });
    return;
  }

  // POST /reject-proposal - 搞钱大王拒绝方案（回到 PROPOSED 重新生成）
  if (req.method === 'POST' && url.pathname === '/reject-proposal') {
    var body = '';
    req.on('data', function(chunk) { body += chunk; });
    req.on('end', async function() {
      try {
        var data = JSON.parse(body);
        if (!data.task_id) {
          return send(400, { error: 'Missing task_id' });
        }

        var reason = data.reason || '方案需要修改';

        // 调用 approve-task.sh reject
        var rejectResult = await execScript('approve-task.sh', ['reject', data.task_id, reason]);

        if (rejectResult) {
          // 重新生成 proposal
          if (scheduler) {
            scheduler.processProposedTasks();
          }
          return send(200, { status: 'proposal-rejected', task_id: data.task_id, reason: reason });
        } else {
          return send(500, { error: 'approve-task.sh reject failed' });
        }
      } catch (e) {
        return send(500, { error: e.message });
      }
    });
    return;
  }

  send(404, { error: 'Not found' });
});

function formatUptime(ms) {
  var sec = Math.floor(ms / 1000);
  var h = Math.floor(sec / 3600);
  var m = Math.floor((sec % 3600) / 60);
  var s = sec % 60;
  return h + 'h ' + m + 'm ' + s + 's';
}

// 主入口
async function main() {
  console.log('\n========================================');
  console.log('  event-daemon - 事件驱动任务管道');
  console.log('========================================\n');

  // 初始化 session 列表
  try {
    var output = execSync('screen -ls 2>/dev/null || echo ""', { encoding: 'utf-8' });
    lastSessions = parseScreenList(output);
    console.log('[startup] Current screen sessions: ' + lastSessions.size);
  } catch (e) {
    console.log('[startup] No screen sessions found');
  }

  // 扫描积压文件
  await scanBacklog();

  // 启动文件监听
  startFileWatcher();

  // 启动 WebSocket Server（Event Bus 广播）
  startWebSocketServer();

  // 启动 Screen 监控（30 秒轮询）
  setInterval(checkScreenSessions, 30000);
  console.log('[startup] Screen monitor started (30s interval)');

  // Agent offline 检测 + 消息队列清理（additive）
  setInterval(function() {
    try {
      markOfflineAgents();
      pruneAgentMessageQueues();
    } catch (e) {
      console.error('[agent] maintenance error:', e && e.message ? e.message : e);
    }
  }, 60 * 1000);

  // 启动时检查 PROPOSED 任务
  if (scheduler) {
    console.log('[startup] Checking for PROPOSED tasks...');
    scheduler.processProposedTasks();
  }

  // 启动 HTTP 服务器
  server.listen(PORT, function() {
    console.log('\n[event-daemon] Listening on port ' + PORT);
    console.log('   POST /event           → 接收事件');
    console.log('   GET  /status          → 查询状态');
    console.log('   GET  /events          → 查看事件列表');
    console.log('   GET  /queue           → 查看队列摘要');
    console.log('   POST /schedule        → 触发调度');
    console.log('   POST /block           → 标记任务卡住');
    console.log('   POST /approve         → 确认 proposal (旧版)');
    console.log('   POST /reject          → 拒绝 proposal (旧版)');
    console.log('   POST /approve-proposal → 确认方案+case (L2-1)');
    console.log('   POST /reject-proposal  → 拒绝方案重新生成');
    console.log('   POST /approve-final    → 最终确认 (L2-4)\n');
    console.log('   POST /agent/register   → Agent 注册');
    console.log('   POST /agent/heartbeat  → Agent 心跳');
    console.log('   POST /agent/message    → Agent 间消息');
    console.log('   GET  /agent/messages   → 拉取 Agent 消息');
    console.log('   GET  /agent/status     → 查询 Agent 状态列表\n');
    console.log('[watch] Monitoring: ' + TMP_DIR + '/task-done-*.json');
    console.log('[archive] Moving to: ' + ARCHIVE_DIR + '/\n');
    // 启动时进行一次任务同步
    syncTasksToHub();
    // 监听 task-queue.json 文件变更
    try {
      if (fs.existsSync(TASK_FILE)) {
        let syncTimer = null;
        fs.watchFile(TASK_FILE, { interval: 2000 }, (curr, prev) => {
          if (curr.mtimeMs !== prev.mtimeMs) {
            if (syncTimer) clearTimeout(syncTimer);
            syncTimer = setTimeout(() => {
              console.log('[task-sync] Detected change in task-queue.json, syncing...');
              syncTasksToHub();
            }, 500);
          }
        });
        console.log('[task-sync] Watching:', TASK_FILE);
      } else {
        console.warn('[task-sync] Task file missing at startup:', TASK_FILE);
      }
    } catch (e) {
      console.error('[task-sync] watchFile error:', e.message);
    }
  });
}

// 优雅退出
process.on('SIGINT', function() {
  console.log('\n[event-daemon] Shutting down...');
  if (watchInterval) clearInterval(watchInterval);
  try {
    if (wss) wss.close();
  } catch (e) {}
  server.close();
  process.exit(0);
});

process.on('SIGTERM', function() {
  console.log('\n[event-daemon] Received SIGTERM');
  if (watchInterval) clearInterval(watchInterval);
  try {
    if (wss) wss.close();
  } catch (e) {}
  server.close();
  process.exit(0);
});

main().catch(function(e) {
  console.error('[fatal]', e);
  process.exit(1);
});
