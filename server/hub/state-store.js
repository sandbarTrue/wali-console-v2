/**
 * StateStore — 统一状态存储
 *
 * 不管数据来自 Direct 还是 Push，存储格式完全一致。
 * 内存为主 + JSON 文件持久化（重启不丢数据）。
 */

const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const CACHE_DIR = path.join(__dirname, '../../.cache');
const CACHE_FILE = (agentId) => path.join(CACHE_DIR, `state-${agentId}.json`);

class StateStore extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
    /** @type {Map<string, AgentState>} */
    this.agents = new Map();
    this._ensureCacheDir();
  }

  _ensureCacheDir() {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
  }

  /**
   * 获取 agent 状态，如果内存没有则尝试从文件读
   */
  get(agentId) {
    if (this.agents.has(agentId)) {
      return this.agents.get(agentId);
    }
    // 尝试从文件恢复
    try {
      const file = CACHE_FILE(agentId);
      if (fs.existsSync(file)) {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.agents.set(agentId, data);
        return data;
      }
    } catch (e) {
      console.error(`[store] Failed to read cache for ${agentId}:`, e.message);
    }
    return null;
  }

  /**
   * 全量更新
   */
  setFull(agentId, payload) {
    const existing = this.agents.get(agentId);
    // 如果全量同步没有带 tasks 或为空，保留现有 tasks（避免覆盖 event-daemon 推送）
    const keepTasks = existing?.tasks && Array.isArray(existing.tasks) && (!payload.tasks || (Array.isArray(payload.tasks) && payload.tasks.length === 0));
    const state = {
      ...payload,
      ...(keepTasks ? { tasks: existing.tasks } : {}),
      _meta: {
        ...(existing?._meta || {}),  // preserve mode, online, name, etc.
        agent_id: agentId,
        last_full_sync: Date.now(),
        last_update: Date.now(),
      },
    };
    this.agents.set(agentId, state);
    this._persist(agentId, state);
    this.emit('update', { agentId, type: 'full', data: state });
    return state;
  }

  /**
   * 增量更新 — 只合并 changed 里声明的域
   */
  setDelta(agentId, delta) {
    let state = this.agents.get(agentId);
    if (!state) {
      // 没有基础状态，增量无法应用，请求全量
      return null;
    }

    const { changed, ...fields } = delta;
    if (!changed || !Array.isArray(changed)) return state;

    for (const domain of changed) {
      if (fields[domain] !== undefined) {
        if (domain === 'tasks' && Array.isArray(fields[domain])) {
          // tasks 做 merge-by-id
          state[domain] = this._mergeTasks(state[domain] || [], fields[domain]);
        } else if (domain === 'usage' && typeof fields[domain] === 'object') {
          // usage 做 deep merge
          state[domain] = { ...(state[domain] || {}), ...fields[domain] };
        } else {
          // 其他域直接覆盖
          state[domain] = fields[domain];
        }
      }
    }

    state._meta = {
      ...state._meta,
      last_update: Date.now(),
    };

    this.agents.set(agentId, state);
    this._persist(agentId, state);
    this.emit('update', { agentId, type: 'delta', changed, data: state });
    return state;
  }

  /**
   * 记录事件（追加到事件列表，保留最近 200 条）
   */
  addEvent(agentId, event) {
    let state = this.agents.get(agentId);
    if (!state) return;

    if (!state.events) state.events = [];
    state.events.unshift({
      ...event,
      received_at: Date.now(),
    });
    if (state.events.length > 200) {
      state.events = state.events.slice(0, 200);
    }

    state._meta = { ...state._meta, last_update: Date.now() };
    this.agents.set(agentId, state);
    this.emit('event', { agentId, event });
  }

  /**
   * 更新 agent 连接状态
   */
  setAgentStatus(agentId, status) {
    let state = this.agents.get(agentId) || {};
    state._meta = {
      ...state._meta,
      agent_id: agentId,
      ...status,
      last_update: Date.now(),
    };
    this.agents.set(agentId, state);
    this.emit('agent_status', { agentId, ...status });
  }

  /**
   * Tasks merge by id
   */
  _mergeTasks(existing, updates) {
    const map = new Map();
    for (const t of existing) map.set(t.id, t);
    for (const t of updates) map.set(t.id, { ...(map.get(t.id) || {}), ...t });
    return Array.from(map.values());
  }

  /**
   * 持久化到文件（异步，不阻塞）
   */
  _persist(agentId, state) {
    const file = CACHE_FILE(agentId);
    // 异步写入，失败不影响主流程
    fs.writeFile(file, JSON.stringify(state, null, 2), (err) => {
      if (err) console.error(`[store] Persist failed for ${agentId}:`, err.message);
    });
  }

  /**
   * 获取所有 agent 的摘要（给前端 auth.ok 用）
   */
  getAgentSummaries() {
    const summaries = [];
    for (const [id, state] of this.agents) {
      summaries.push({
        id,
        name: state._meta?.name || id,
        mode: state._meta?.mode || 'unknown',
        online: state._meta?.online || false,
        last_update: state._meta?.last_update || null,
      });
    }
    return summaries;
  }
}

module.exports = { StateStore };
