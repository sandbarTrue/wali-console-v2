#!/usr/bin/env node
/**
 * Hub — 管理端 WS 服务
 *
 * 两个 WS 端点：
 *   /ws/agent   ← OpenClaw Connector 连入（Push 模式）
 *   /ws/console ← 前端浏览器连入
 *
 * 同时为每个 agent 尝试 Direct 模式（主动连 Gateway）
 */

const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const fs = require('fs');
const path = require('path');
const yaml = require('./yaml-parse');
const { StateStore } = require('./state-store');
const { DirectBridge } = require('./direct-bridge');

// ========== 加载配置 ==========
const CONFIG_PATH = process.env.CONSOLE_CONFIG || path.join(__dirname, '../../console.yaml');

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  return yaml.parse(raw);
}

// ========== Hub 主类 ==========
class Hub {
  constructor(config) {
    this.config = config;
    this.store = new StateStore();

    /** @type {Map<string, WebSocket>} agentId → Connector WS */
    this.agentConnections = new Map();

    /** @type {Map<string, DirectBridge>} agentId → DirectBridge */
    this.directBridges = new Map();

    /** @type {Set<WebSocket>} 前端连接 */
    this.consoles = new Set();

    /** @type {Map<string, { resolve, reject, timer }>} 指令回调 */
    this.pendingCommands = new Map();

    // Agent 配置索引
    this.agentConfigs = new Map();
    for (const agent of config.agents || []) {
      this.agentConfigs.set(agent.id, agent);
      // 初始化 agent 状态
      this.store.setAgentStatus(agent.id, {
        name: agent.name,
        mode: 'waiting',
        online: false,
      });
    }

    // 数据变更 → 广播给前端
    this.store.on('update', (info) => this._broadcastToConsoles(info));
    this.store.on('event', (info) => this._broadcastToConsoles({ type: 'event', ...info }));
    this.store.on('agent_status', (info) => this._broadcastToConsoles({ type: 'agent.status', ...info }));
  }

  start() {
    const port = this.config.server?.port || 3000;

    // HTTP server（后续可加 REST API）
    this.httpServer = http.createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end('');
        return;
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', agents: this.store.getAgentSummaries() }));
        return;
      }

      // 任务同步（来自 event-daemon）
      if (req.method === 'POST' && url.pathname === '/api/tasks/sync') {
        let body = '';
        req.on('data', (chunk) => body += chunk);
        req.on('end', () => {
          try {
            const payload = JSON.parse(body || '{}');
            const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
            const state = this.store.get('main');
            if (state) {
              this.store.setDelta('main', { changed: ['tasks'], tasks });
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, count: tasks.length }));
          } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: e.message }));
          }
        });
        return;
      }

      // 查询任务（便于验证）
      if (req.method === 'GET' && url.pathname === '/api/tasks/sync') {
        const st = this.store.get('main');
        const tasks = st?.tasks || [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, tasks, count: tasks.length }));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    // Agent WS
    this.agentWss = new WebSocketServer({ noServer: true });
    this.agentWss.on('connection', (ws) => this._onAgentConnection(ws));

    // Console WS
    this.consoleWss = new WebSocketServer({ noServer: true });
    this.consoleWss.on('connection', (ws) => this._onConsoleConnection(ws));

    // 路由 upgrade 到不同的 WS server
    this.httpServer.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname === '/ws/agent') {
        this.agentWss.handleUpgrade(req, socket, head, (ws) => {
          this.agentWss.emit('connection', ws, req);
        });
      } else if (url.pathname === '/ws/console') {
        this.consoleWss.handleUpgrade(req, socket, head, (ws) => {
          this.consoleWss.emit('connection', ws, req);
        });
      } else {
        socket.destroy();
      }
    });

    this.httpServer.listen(port, () => {
      console.log(`[hub] Listening on port ${port}`);
      console.log(`[hub] Agent WS:   ws://localhost:${port}/ws/agent`);
      console.log(`[hub] Console WS: ws://localhost:${port}/ws/console`);
      console.log(`[hub] Health:     http://localhost:${port}/health`);
    });

    // 对每个 agent 尝试 Direct 模式
    for (const [agentId, agentConfig] of this.agentConfigs) {
      if (agentConfig.gateway?.url) {
        this._tryDirect(agentId, agentConfig);
      }
    }
  }

  // ========== Direct 模式 ==========

  async _tryDirect(agentId, agentConfig) {
    console.log(`[hub] Trying Direct mode for agent "${agentId}" → ${agentConfig.gateway.url}`);
    try {
      const bridge = new DirectBridge({
        agentId,
        gatewayUrl: agentConfig.gateway.url,
        gatewayToken: agentConfig.gateway.token,
        onData: (type, payload) => this._onDirectData(agentId, type, payload),
        onDisconnect: () => this._onDirectDisconnect(agentId),
      });

      await bridge.connect();
      this.directBridges.set(agentId, bridge);
      this.store.setAgentStatus(agentId, { mode: 'direct', online: true });
      console.log(`[hub] ✅ Agent "${agentId}" connected in Direct mode`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : JSON.stringify(err);
      console.log(`[hub] ❌ Direct mode failed for "${agentId}": ${errMsg}`);
      console.log(`[hub] Agent "${agentId}" waiting for Connector (Push mode)...`);
      this.store.setAgentStatus(agentId, { mode: 'waiting', online: false });
    }
  }

  _onDirectData(agentId, type, payload) {
    if (type === 'sync.full') {
      this.store.setFull(agentId, payload);
    } else if (type === 'sync.delta') {
      this.store.setDelta(agentId, payload);
    } else if (type === 'event') {
      this.store.addEvent(agentId, payload);
    }
  }

  _onDirectDisconnect(agentId) {
    console.log(`[hub] Direct bridge disconnected for "${agentId}"`);
    this.directBridges.delete(agentId);

    // 检查是否有 Connector 在线
    if (this.agentConnections.has(agentId)) {
      console.log(`[hub] Falling back to Push mode for "${agentId}"`);
      this.store.setAgentStatus(agentId, { mode: 'push', online: true });
    } else {
      this.store.setAgentStatus(agentId, { mode: 'offline', online: false });
      // 尝试重连 Direct
      const config = this.agentConfigs.get(agentId);
      if (config?.gateway?.url) {
        setTimeout(() => this._tryDirect(agentId, config), 10000);
      }
    }
  }

  // ========== Agent (Connector) 连接处理 ==========

  _onAgentConnection(ws) {
    let authed = false;
    let agentId = null;

    // 30 秒内必须认证
    const authTimer = setTimeout(() => {
      if (!authed) {
        ws.close(4001, 'Auth timeout');
      }
    }, 30000);

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      // 未认证，只接受 auth
      if (!authed) {
        if (msg.type !== 'auth') {
          ws.close(4002, 'Auth required');
          return;
        }
        const result = this._authAgent(msg);
        if (!result.ok) {
          ws.send(JSON.stringify({ type: 'auth.fail', reason: result.reason }));
          ws.close(4003, result.reason);
          return;
        }
        authed = true;
        agentId = msg.agent_id;
        clearTimeout(authTimer);

        // 存连接
        const existingWs = this.agentConnections.get(agentId);
        if (existingWs && existingWs.readyState === WebSocket.OPEN) {
          existingWs.close(4010, 'Replaced by new connection');
        }
        this.agentConnections.set(agentId, ws);

        // 更新状态（如果没有 Direct 在线，用 Push）
        if (!this.directBridges.has(agentId)) {
          this.store.setAgentStatus(agentId, { mode: 'push', online: true });
        }

        ws.send(JSON.stringify({
          type: 'auth.ok',
          mode: 'push',
          server_time: Date.now(),
        }));

        // 请求全量同步
        ws.send(JSON.stringify({ type: 'sync.request' }));
        console.log(`[hub] Agent "${agentId}" authenticated (Push mode)`);
        return;
      }

      // 已认证，处理业务消息
      this._handleAgentMessage(agentId, msg);
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (agentId && this.agentConnections.get(agentId) === ws) {
        this.agentConnections.delete(agentId);
        console.log(`[hub] Agent "${agentId}" disconnected (Push)`);

        // 如果没有 Direct 在线 → offline
        if (!this.directBridges.has(agentId)) {
          this.store.setAgentStatus(agentId, { mode: 'offline', online: false });
        }
      }
    });

    ws.on('error', (err) => {
      console.error('[hub] Agent WS error:', err.message);
    });
  }

  _authAgent(msg) {
    const { agent_id, token } = msg;
    if (!agent_id || !token) {
      return { ok: false, reason: 'Missing agent_id or token' };
    }
    const config = this.agentConfigs.get(agent_id);
    if (!config) {
      return { ok: false, reason: `Unknown agent: ${agent_id}` };
    }
    if (config.connector?.token !== token) {
      return { ok: false, reason: 'Invalid token' };
    }
    return { ok: true };
  }

  _handleAgentMessage(agentId, msg) {
    switch (msg.type) {
      case 'sync.full':
        this.store.setFull(agentId, msg.payload);
        break;

      case 'sync.delta':
        const result = this.store.setDelta(agentId, msg.payload);
        if (!result) {
          // 增量失败，请求全量
          const ws = this.agentConnections.get(agentId);
          if (ws) ws.send(JSON.stringify({ type: 'sync.request' }));
        }
        break;

      case 'event':
        this.store.addEvent(agentId, {
          event: msg.event,
          payload: msg.payload,
          ts: msg.ts,
        });
        break;

      case 'heartbeat':
        this.store.setAgentStatus(agentId, {
          last_heartbeat: Date.now(),
          agent_status: msg.agent_status,
        });
        break;

      case 'command.result':
        this._resolveCommand(msg.id, msg);
        break;

      default:
        console.log(`[hub] Unknown agent message type: ${msg.type}`);
    }
  }

  // ========== Console（前端）连接处理 ==========

  _onConsoleConnection(ws) {
    let authed = false;

    const authTimer = setTimeout(() => {
      if (!authed) ws.close(4001, 'Auth timeout');
    }, 15000);

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (!authed) {
        if (msg.type !== 'auth') {
          ws.close(4002, 'Auth required');
          return;
        }
        if (msg.token !== this.config.auth?.console_token) {
          ws.send(JSON.stringify({ type: 'auth.fail', reason: 'Invalid token' }));
          ws.close(4003, 'Invalid token');
          return;
        }
        authed = true;
        clearTimeout(authTimer);
        this.consoles.add(ws);

        // 发送 agent 列表 + 当前状态
        const agents = [];
        for (const [id, config] of this.agentConfigs) {
          const state = this.store.get(id);
          agents.push({
            id,
            name: config.name,
            mode: state?._meta?.mode || 'waiting',
            online: state?._meta?.online || false,
          });
        }
        ws.send(JSON.stringify({ type: 'auth.ok', agents }));

        // 对每个在线 agent 发送全量状态
        for (const [id] of this.agentConfigs) {
          const state = this.store.get(id);
          if (state) {
            ws.send(JSON.stringify({ type: 'state.full', agent_id: id, data: state }));
          }
        }
        console.log(`[hub] Console connected (total: ${this.consoles.size})`);
        return;
      }

      // 已认证，处理业务消息
      this._handleConsoleMessage(ws, msg);
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      this.consoles.delete(ws);
    });

    ws.on('error', (err) => {
      console.error('[hub] Console WS error:', err.message);
    });
  }

  async _handleConsoleMessage(ws, msg) {
    switch (msg.type) {
      case 'subscribe':
        // 目前默认订阅所有 agent，后续可细化
        break;

      case 'command': {
        const { id, agent_id, method, params } = msg;
        if (!agent_id || !method) {
          ws.send(JSON.stringify({ type: 'command.result', id, ok: false, error: 'Missing agent_id or method' }));
          return;
        }
        try {
          const result = await this._executeCommand(agent_id, id, method, params || {});
          ws.send(JSON.stringify({ type: 'command.result', id, ok: true, payload: result }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'command.result', id, ok: false, error: err.message }));
        }
        break;
      }

      case 'query': {
        const { agent_id, domain } = msg;
        const state = this.store.get(agent_id);
        if (!state) {
          ws.send(JSON.stringify({ type: 'query.result', id: msg.id, ok: false, error: 'Agent not found' }));
          return;
        }
        const data = domain ? state[domain] : state;
        ws.send(JSON.stringify({ type: 'query.result', id: msg.id, ok: true, data }));
        break;
      }

      default:
        console.log(`[hub] Unknown console message type: ${msg.type}`);
    }
  }

  // ========== 指令执行 ==========

  async _executeCommand(agentId, cmdId, method, params) {
    // 优先 Direct 模式（延迟最低）
    const bridge = this.directBridges.get(agentId);
    if (bridge && bridge.connected) {
      return bridge.request(method, params);
    }

    // 其次 Push 模式（通过 Connector 转发）
    const ws = this.agentConnections.get(agentId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      return this._sendCommandToAgent(ws, cmdId, method, params);
    }

    throw new Error(`Agent "${agentId}" is offline`);
  }

  _sendCommandToAgent(ws, cmdId, method, params) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(cmdId);
        reject(new Error('Command timeout (30s)'));
      }, 30000);

      this.pendingCommands.set(cmdId, { resolve, reject, timer });

      ws.send(JSON.stringify({
        type: 'command',
        id: cmdId,
        method,
        params,
      }));
    });
  }

  _resolveCommand(cmdId, msg) {
    const pending = this.pendingCommands.get(cmdId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingCommands.delete(cmdId);
    if (msg.ok) {
      pending.resolve(msg.payload);
    } else {
      pending.reject(new Error(msg.error || 'Command failed'));
    }
  }

  // ========== 广播给前端 ==========

  _broadcastToConsoles(data) {
    const msg = JSON.stringify(data);
    for (const ws of this.consoles) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(msg);
      }
    }
  }
}

// ========== 启动 ==========
try {
  const config = loadConfig();
  const hub = new Hub(config);
  hub.start();
} catch (err) {
  console.error('[hub] Failed to start:', err.message);
  process.exit(1);
}
