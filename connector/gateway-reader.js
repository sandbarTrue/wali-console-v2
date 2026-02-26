/**
 * GatewayReader — 读取本地 OpenClaw Gateway 数据
 *
 * 以 operator 身份连接本地 Gateway WS，
 * 提供统一的数据读取和指令执行接口。
 */

const WebSocket = require('ws');
const crypto = require('crypto');

class GatewayReader {
  constructor({ gatewayUrl, gatewayToken }) {
    this.gatewayUrl = gatewayUrl || 'ws://127.0.0.1:18789';
    this.gatewayToken = gatewayToken || '';
    this.ws = null;
    this.connected = false;
    this.pendingRequests = new Map();
    this._connectResolve = null;
  }

  /**
   * 连接本地 Gateway
   */
  connect() {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Gateway connection timeout'));
        if (this.ws) this.ws.close();
      }, 10000);

      this.ws = new WebSocket(this.gatewayUrl);

      this.ws.on('open', () => {
        // 等 challenge
      });

      this.ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }

        if (!this.connected) {
          if (msg.type === 'event' && msg.event === 'connect.challenge') {
            this._doHandshake(msg.payload, resolve, reject, timeout);
          } else if (msg.type === 'res' && this._connectResolve) {
            clearTimeout(timeout);
            if (msg.ok && msg.payload?.type === 'hello-ok') {
              this.connected = true;
              this._connectResolve = null;
              resolve();
            } else {
              reject(new Error(msg.payload?.error || msg.error || 'Auth failed'));
            }
          }
          return;
        }

        // 正常消息处理
        if (msg.type === 'res') {
          const pending = this.pendingRequests.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingRequests.delete(msg.id);
            if (msg.ok) {
              pending.resolve(msg.payload);
            } else {
              pending.reject(new Error(msg.error || 'RPC failed'));
            }
          }
        }
      });

      this.ws.on('close', () => {
        this.connected = false;
        this._rejectAll('Connection closed');
      });

      this.ws.on('error', (err) => {
        if (!this.connected) reject(err);
      });
    });
  }

  _doHandshake(challenge, resolve, reject, timeout) {
    const id = crypto.randomUUID();
    this._connectResolve = { resolve, reject };

    this.ws.send(JSON.stringify({
      type: 'req',
      id,
      method: 'connect',
      params: {
        minProtocol: 3,
        maxProtocol: 3,
        client: {
          id: 'wali-connector',
          version: '1.0.0',
          platform: 'server',
          mode: 'operator',
        },
        role: 'operator',
        scopes: ['operator.read', 'operator.write'],
        caps: [],
        commands: [],
        permissions: {},
        auth: { token: this.gatewayToken },
        locale: 'zh-CN',
        nonce: challenge.nonce,
        ts: challenge.ts,
      },
    }));
  }

  /**
   * 发 RPC 请求
   */
  request(method, params = {}) {
    if (!this.connected) {
      return Promise.reject(new Error('Gateway not connected'));
    }

    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, 30000);

      this.pendingRequests.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ type: 'req', id, method, params }));
    });
  }

  /**
   * 获取全量快照 — 调多个 Gateway RPC 汇总
   */
  async getFullSnapshot() {
    const results = await Promise.allSettled([
      this.request('sessions.list', { messageLimit: 0 }),
      this.request('cron.list', { includeDisabled: true }),
      this.request('session.status', {}),
    ]);

    const sessions = results[0].status === 'fulfilled' ? results[0].value?.sessions || [] : [];
    const crons = results[1].status === 'fulfilled' ? results[1].value?.jobs || [] : [];
    const usage = results[2].status === 'fulfilled' ? results[2].value || {} : {};

    // TODO: 任务数据从本地 task-queue.json 或 event-daemon 读取
    // 目前先留空，后续 P2 补充
    const tasks = await this._readLocalTasks();

    return {
      agent_status: {
        uptime: process.uptime(),
        gateway_connected: this.connected,
        last_sync: Date.now(),
      },
      sessions,
      tasks,
      usage,
      crons,
      skills: [], // TODO: Gateway 暂无 skills.list RPC
    };
  }

  /**
   * 读本地任务数据（兼容现有的 task-queue.json）
   */
  async _readLocalTasks() {
    const possiblePaths = [
      '/tmp/wali-tasks.json',
      '/root/.openclaw/workspace/task-queue.json',
    ];

    for (const p of possiblePaths) {
      try {
        const fs = require('fs');
        if (fs.existsSync(p)) {
          const data = JSON.parse(fs.readFileSync(p, 'utf8'));
          return data.wali_status?.tasks?.tasks || data.tasks || [];
        }
      } catch {
        continue;
      }
    }
    return [];
  }

  _rejectAll(reason) {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }

  disconnect() {
    this._rejectAll('Disconnected');
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
  }
}

module.exports = { GatewayReader };
