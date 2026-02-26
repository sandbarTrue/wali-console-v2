/**
 * DirectBridge — Hub 直连 OpenClaw Gateway 的桥接器
 *
 * 当 Hub 能直接访问 Gateway WS 时使用。
 * 以 operator 身份连接 Gateway，订阅事件、调用 RPC。
 * 数据转换为统一格式后写入 StateStore。
 */

const WebSocket = require('ws');
const crypto = require('crypto');

class DirectBridge {
  constructor({ agentId, gatewayUrl, gatewayToken, onData, onDisconnect }) {
    this.agentId = agentId;
    this.gatewayUrl = gatewayUrl;
    this.gatewayToken = gatewayToken;
    this.onData = onData;
    this.onDisconnect = onDisconnect;

    this.ws = null;
    this.connected = false;
    this.pendingRequests = new Map();
    this.syncTimer = null;
    this.healthTimer = null;
    this._shouldReconnect = true;
  }

  /**
   * 连接 Gateway，完成握手
   */
  connect() {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Connection timeout (10s)'));
        if (this.ws) this.ws.close();
      }, 10000);

      try {
        this.ws = new WebSocket(this.gatewayUrl);
      } catch (err) {
        clearTimeout(timeout);
        reject(err);
        return;
      }

      this.ws.on('open', () => {
        console.log(`[direct-bridge] WS connected to ${this.gatewayUrl}, waiting for challenge...`);
      });

      this.ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }

        // 握手阶段
        if (!this.connected) {
          console.log(`[direct-bridge] Handshake msg: type=${msg.type} event=${msg.event || msg.method || '-'}`);
          if (msg.type === 'event' && msg.event === 'connect.challenge') {
            this._handleChallenge(msg.payload, resolve, reject, timeout);
          } else if (msg.type === 'res') {
            this._handleConnectResponse(msg, resolve, reject, timeout);
          }
          return;
        }

        // 已连接，处理消息
        this._handleMessage(msg);
      });

      this.ws.on('close', () => {
        clearTimeout(timeout);
        const wasConnected = this.connected;
        this.connected = false;
        this._clearTimers();
        this._rejectAllPending('Connection closed');
        if (wasConnected) {
          this.onDisconnect?.();
          if (this._shouldReconnect) {
            setTimeout(() => this.connect().catch(() => {}), 10000);
          }
        }
      });

      this.ws.on('error', (err) => {
        // WS error event can be an ErrorEvent or Error
        const errMsg = err instanceof Error ? err.message : (err?.message || JSON.stringify(err) || String(err));
        clearTimeout(timeout);
        if (!this.connected) {
          reject(new Error(errMsg));
        }
      });
    });
  }

  _handleChallenge(challenge, resolve, reject, timeout) {
    const connectId = crypto.randomUUID();
    this._connectResolve = { id: connectId, resolve, reject, timeout };

    // Gateway connect schema (additionalProperties: false):
    //   minProtocol, maxProtocol, client{id,version,platform,mode,...},
    //   caps, commands, permissions, pathEnv, role, scopes,
    //   device{id,publicKey,signature,signedAt,nonce}, auth{token,password},
    //   locale, userAgent
    // client.id must be one of: webchat-ui, openclaw-control-ui, webchat, cli,
    //   gateway-client, openclaw-macos, openclaw-ios, openclaw-android,
    //   node-host, test, fingerprint, openclaw-probe
    // client.mode must be one of: webchat, cli, ui, backend, node, probe, test
    // nonce belongs INSIDE device block (for device-key auth), NOT at root.
    // We use token auth → no device block needed, challenge nonce is ignored.

    const req = {
      type: 'req',
      id: connectId,
      method: 'connect',
      params: {
        minProtocol: 3,
        maxProtocol: 3,
        client: {
          id: 'gateway-client',
          version: '1.0.0',
          platform: process.platform,
          mode: 'backend',
        },
        role: 'operator',
        scopes: ['operator.admin'],
        caps: [],
        auth: { token: this.gatewayToken },
        locale: 'zh-CN',
      },
    };

    console.log(`[direct-bridge] Sending connect request:`, JSON.stringify(req).substring(0, 500));
    this.ws.send(JSON.stringify(req));
  }

  _handleConnectResponse(msg, resolve, reject, timeout) {
    if (!this._connectResolve || msg.id !== this._connectResolve.id) {
      // 可能是其他响应
      this._handleResponse(msg);
      return;
    }

    clearTimeout(timeout);
    const { resolve: connResolve, reject: connReject } = this._connectResolve;
    this._connectResolve = null;

    console.log(`[direct-bridge] Connect response:`, JSON.stringify(msg).substring(0, 500));
    if (msg.ok) {
      this.connected = true;
      console.log(`[direct-bridge] ✅ Connected to Gateway as operator`);
      this._startSync();
      connResolve();
    } else {
      // msg.error can be an object {code, message} or a string
      const error = typeof msg.error === 'object'
        ? (msg.error?.message || JSON.stringify(msg.error))
        : (msg.error || 'Auth failed');
      console.error(`[direct-bridge] ❌ Connect rejected:`, error);
      connReject(new Error(error));
    }
  }

  _handleMessage(msg) {
    if (msg.type === 'res') {
      this._handleResponse(msg);
    } else if (msg.type === 'event') {
      this._handleEvent(msg);
    }
  }

  _handleResponse(msg) {
    const pending = this.pendingRequests.get(msg.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingRequests.delete(msg.id);
    if (msg.ok) {
      pending.resolve(msg.payload);
    } else {
      const error = typeof msg.error === 'object'
        ? (msg.error?.message || JSON.stringify(msg.error))
        : (msg.error || 'Request failed');
      pending.reject(new Error(error));
    }
  }

  _handleEvent(msg) {
    // Gateway 事件转为统一格式
    this.onData?.('event', {
      event: msg.event,
      payload: msg.payload,
      ts: Date.now(),
    });
  }

  /**
   * 发送 RPC 请求到 Gateway
   */
  request(method, params = {}) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected'));
    }

    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error('Request timeout (30s)'));
      }, 30000);

      this.pendingRequests.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ type: 'req', id, method, params }));
    });
  }

  /**
   * 启动定期同步
   */
  _startSync() {
    // 首次全量同步
    this._fullSync();

    // 每 30 秒增量同步
    this.syncTimer = setInterval(() => this._fullSync(), 30000);

    // 每 60 秒健康检查
    this.healthTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) {
        this.connected = false;
        this.onDisconnect?.();
      }
    }, 60000);
  }

  /**
   * 全量同步：从 Gateway 拉数据，转为统一格式
   */
  async _fullSync() {
    try {
      const results = await Promise.allSettled([
        this.request('sessions.list', {}),
        this.request('cron.list', { includeDisabled: true }),
        this.request('usage.status', {}),
        this.request('usage.cost', {}),
        this.request('channels.status', {}),
        this.request('config.get', {}),
        this.request('status', {}),
      ]);

      const [sessRes, cronRes, usageRes, costRes, channelsRes, configRes, statusRes] = results;
      const sessions = sessRes.status === 'fulfilled' ? sessRes.value : null;
      const crons = cronRes.status === 'fulfilled' ? cronRes.value : null;
      const usage = usageRes.status === 'fulfilled' ? usageRes.value : null;
      const cost = costRes.status === 'fulfilled' ? costRes.value : null;
      const channels = channelsRes.status === 'fulfilled' ? channelsRes.value : null;
      const config = configRes.status === 'fulfilled' ? configRes.value : null;
      const status = statusRes.status === 'fulfilled' ? statusRes.value : null;

      // Log any failures (quietly, some methods may not exist)
      const names = ['sessions.list', 'cron.list', 'usage.status', 'usage.cost', 'channels.status', 'config.get', 'status'];
      for (const [i, r] of results.entries()) {
        if (r.status === 'rejected' && !r.reason?.message?.includes('Unknown method')) {
          console.warn(`[direct-bridge] RPC ${names[i]} failed:`, r.reason?.message || r.reason);
        }
      }

      // Build skills list from config
      const skills = [];
      if (config?.config?.plugins?.entries) {
        for (const [name, entry] of Object.entries(config.config.plugins.entries)) {
          if (entry && typeof entry === 'object') {
            skills.push({ name, type: 'plugin', status: entry.enabled ? 'active' : 'disabled' });
          }
        }
      }
      // Also scan workspace skills dir
      try {
        const fs = require('fs');
        const path = require('path');
        const skillsDir = config?.config?.agents?.defaults?.workspace
          ? path.join(config.config.agents.defaults.workspace, 'skills')
          : '/root/.openclaw/workspace/skills';
        if (fs.existsSync(skillsDir)) {
          for (const name of fs.readdirSync(skillsDir)) {
            const skillMd = path.join(skillsDir, name, 'SKILL.md');
            if (fs.existsSync(skillMd)) {
              let description = '';
              try {
                const content = fs.readFileSync(skillMd, 'utf8');
                const descMatch = content.match(/^description:\s*(.+)/m);
                if (descMatch) description = descMatch[1].trim();
              } catch {}
              skills.push({ name, type: 'custom', status: 'active', description });
            }
          }
        }
        // Builtin skills
        const builtinDir = '/root/.nvm/versions/node/v24.10.0/lib/node_modules/openclaw/skills';
        if (fs.existsSync(builtinDir)) {
          for (const name of fs.readdirSync(builtinDir)) {
            const skillMd = path.join(builtinDir, name, 'SKILL.md');
            if (fs.existsSync(skillMd)) {
              skills.push({ name, type: 'builtin', status: 'active' });
            }
          }
        }
      } catch {}

      // Build models from config
      const models = [];
      if (config?.config?.models?.providers) {
        for (const [provider, pConfig] of Object.entries(config.config.models.providers)) {
          if (pConfig && Array.isArray(pConfig.models)) {
            for (const m of pConfig.models) {
              models.push({
                provider,
                id: m.id,
                name: m.name || m.id,
                reasoning: m.reasoning || false,
                cost: m.cost || {},
              });
            }
          }
        }
      }

      const payload = {
        agent_status: {
          gateway_connected: true,
          last_sync: Date.now(),
          uptime: status?.uptime || null,
          memory_mb: status?.memory?.rss ? Math.round(status.memory.rss / 1048576) : null,
        },
        sessions: sessions?.sessions || [],
        crons: crons?.jobs || [],
        usage: usage || {},
        cost: cost || {},
        channels: channels || {},
        skills,
        models,
        config: config?.config || {},
        tasks: [],  // task-queue 后续接入
        events: [],
      };

      console.log(`[direct-bridge] Sync: ${payload.sessions.length} sessions, ${payload.crons.length} crons, ${payload.skills.length} skills, ${payload.models.length} models`);
      this.onData?.('sync.full', payload);
    } catch (err) {
      console.error(`[direct-bridge] Sync failed for "${this.agentId}":`, err.message);
    }
  }

  _clearTimers() {
    if (this.syncTimer) { clearInterval(this.syncTimer); this.syncTimer = null; }
    if (this.healthTimer) { clearInterval(this.healthTimer); this.healthTimer = null; }
  }

  _rejectAllPending(reason) {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }

  disconnect() {
    this._shouldReconnect = false;
    this._clearTimers();
    this._rejectAllPending('Disconnected');
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
  }
}

module.exports = { DirectBridge };
