#!/usr/bin/env node
/**
 * Connector — OpenClaw 侧的数据推送进程
 *
 * 职责：
 * 1. 连管理端 Hub（主动出站 WS）
 * 2. 读本地 Gateway 数据 → 推到 Hub
 * 3. 接收 Hub 指令 → 调本地 Gateway 执行
 *
 * 只在 Push 模式下需要运行。
 */

const WebSocket = require('ws');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const yamlParse = require('../server/hub/yaml-parse');
const { GatewayReader } = require('./gateway-reader');

// ========== 加载配置 ==========
const CONFIG_PATH = process.env.CONNECTOR_CONFIG || path.join(__dirname, 'connector.yaml');

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  return yamlParse.parse(raw);
}

// ========== Connector 主类 ==========
class Connector {
  constructor(config) {
    this.config = config;
    this.hubUrl = config.hub.url;
    this.hubToken = config.hub.token;
    this.agentId = config.agent.id;
    this.agentName = config.agent.name;

    this.ws = null;
    this.authed = false;
    this._shouldReconnect = true;
    this._reconnectDelay = 1000;
    this._maxReconnectDelay = 60000;

    // 同步间隔
    this.fullInterval = (config.sync?.full_interval || 300) * 1000;
    this.deltaInterval = (config.sync?.delta_interval || 10) * 1000;
    this.heartbeatInterval = (config.sync?.heartbeat_interval || 15) * 1000;

    // Gateway 读取器
    this.reader = new GatewayReader({
      gatewayUrl: config.gateway.url,
      gatewayToken: config.gateway.token,
    });

    this._fullTimer = null;
    this._deltaTimer = null;
    this._heartbeatTimer = null;

    // 上一次同步的数据快照（用于增量对比）
    this._lastSnapshot = null;
  }

  async start() {
    console.log(`[connector] Agent: ${this.agentId} (${this.agentName})`);
    console.log(`[connector] Hub: ${this.hubUrl}`);
    console.log(`[connector] Gateway: ${this.config.gateway.url}`);

    // 先连 Gateway
    try {
      await this.reader.connect();
      console.log('[connector] ✅ Connected to local Gateway');
    } catch (err) {
      console.error('[connector] ❌ Cannot connect to local Gateway:', err.message);
      console.error('[connector] Will retry when connecting to Hub...');
    }

    // 连 Hub
    await this.connectHub();
  }

  async connectHub() {
    console.log(`[connector] Connecting to Hub...`);

    try {
      this.ws = new WebSocket(this.hubUrl);
    } catch (err) {
      console.error(`[connector] WS create failed:`, err.message);
      this._scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      console.log('[connector] WS connected, authenticating...');
      this._reconnectDelay = 1000; // 重置退避
      this.ws.send(JSON.stringify({
        type: 'auth',
        agent_id: this.agentId,
        token: this.hubToken,
        version: '1.0.0',
        capabilities: ['sync', 'command', 'event'],
      }));
    });

    this.ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this._handleMessage(msg);
    });

    this.ws.on('close', (code, reason) => {
      console.log(`[connector] WS closed: ${code} ${reason || ''}`);
      this.authed = false;
      this._clearTimers();
      if (this._shouldReconnect) {
        this._scheduleReconnect();
      }
    });

    this.ws.on('error', (err) => {
      console.error(`[connector] WS error:`, err.message);
    });
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'auth.ok':
        console.log(`[connector] ✅ Authenticated (mode: ${msg.mode})`);
        this.authed = true;
        this._startSync();
        break;

      case 'auth.fail':
        console.error(`[connector] ❌ Auth failed: ${msg.reason}`);
        this._shouldReconnect = false;
        this.ws.close();
        break;

      case 'sync.request':
        console.log('[connector] Hub requested full sync');
        this._fullSync();
        break;

      case 'command':
        this._handleCommand(msg);
        break;

      case 'ping':
        this._send({ type: 'pong' });
        break;

      default:
        console.log(`[connector] Unknown message type: ${msg.type}`);
    }
  }

  // ========== 指令处理 ==========

  async _handleCommand(msg) {
    const { id, method, params } = msg;
    console.log(`[connector] Command: ${method} (${id})`);

    try {
      const result = await this.reader.request(method, params || {});
      this._send({
        type: 'command.result',
        id,
        ok: true,
        payload: result,
      });
    } catch (err) {
      console.error(`[connector] Command failed: ${method}:`, err.message);
      this._send({
        type: 'command.result',
        id,
        ok: false,
        error: err.message,
      });
    }
  }

  // ========== 数据同步 ==========

  _startSync() {
    // 立即全量同步
    this._fullSync();

    // 定时全量
    this._fullTimer = setInterval(() => this._fullSync(), this.fullInterval);

    // 定时增量
    this._deltaTimer = setInterval(() => this._deltaSync(), this.deltaInterval);

    // 定时心跳
    this._heartbeatTimer = setInterval(() => this._heartbeat(), this.heartbeatInterval);
  }

  async _fullSync() {
    try {
      const snapshot = await this.reader.getFullSnapshot();
      this._lastSnapshot = snapshot;

      this._send({
        type: 'sync.full',
        ts: Date.now(),
        payload: snapshot,
      });
    } catch (err) {
      console.error('[connector] Full sync failed:', err.message);
    }
  }

  async _deltaSync() {
    if (!this._lastSnapshot) return;

    try {
      const current = await this.reader.getFullSnapshot();
      const delta = this._computeDelta(this._lastSnapshot, current);

      if (delta) {
        this._send({
          type: 'sync.delta',
          ts: Date.now(),
          payload: delta,
        });
      }

      this._lastSnapshot = current;
    } catch (err) {
      // 增量失败不打日志（频繁）
    }
  }

  _computeDelta(prev, current) {
    const changed = [];
    const delta = {};

    // 简单的 JSON 字符串对比（快速检测变化）
    const domains = ['sessions', 'tasks', 'usage', 'crons', 'skills'];
    for (const domain of domains) {
      const prevStr = JSON.stringify(prev[domain] || null);
      const currStr = JSON.stringify(current[domain] || null);
      if (prevStr !== currStr) {
        changed.push(domain);
        delta[domain] = current[domain];
      }
    }

    if (changed.length === 0) return null;

    return { changed, ...delta };
  }

  _heartbeat() {
    this._send({
      type: 'heartbeat',
      ts: Date.now(),
      agent_status: {
        uptime: process.uptime(),
        memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        gateway_connected: this.reader.connected,
      },
    });
  }

  // ========== 工具方法 ==========

  _send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  _clearTimers() {
    if (this._fullTimer) { clearInterval(this._fullTimer); this._fullTimer = null; }
    if (this._deltaTimer) { clearInterval(this._deltaTimer); this._deltaTimer = null; }
    if (this._heartbeatTimer) { clearInterval(this._heartbeatTimer); this._heartbeatTimer = null; }
  }

  _scheduleReconnect() {
    console.log(`[connector] Reconnecting in ${this._reconnectDelay / 1000}s...`);
    setTimeout(() => this.connectHub(), this._reconnectDelay);
    this._reconnectDelay = Math.min(this._reconnectDelay * 1.5, this._maxReconnectDelay);
  }

  stop() {
    this._shouldReconnect = false;
    this._clearTimers();
    this.reader.disconnect();
    if (this.ws) this.ws.close();
  }
}

// ========== 启动 ==========
try {
  const config = loadConfig();
  const connector = new Connector(config);
  connector.start().catch(err => {
    console.error('[connector] Fatal:', err.message);
    process.exit(1);
  });

  process.on('SIGINT', () => { connector.stop(); process.exit(0); });
  process.on('SIGTERM', () => { connector.stop(); process.exit(0); });
} catch (err) {
  console.error('[connector] Config error:', err.message);
  process.exit(1);
}
