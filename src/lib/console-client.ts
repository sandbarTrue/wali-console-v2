/**
 * ConsoleClient — 前端连管理端 Hub 的统一客户端
 *
 * 替代原来的 gateway-client.ts + api.ts 的数据获取逻辑。
 * 前端只跟 Hub 通信，不直连 OpenClaw。
 */

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface AgentInfo {
  id: string;
  name: string;
  mode: 'direct' | 'push' | 'waiting' | 'offline';
  online: boolean;
}

export interface AgentState {
  agent_status?: {
    uptime?: number;
    gateway_connected?: boolean;
    last_sync?: number;
    memory_mb?: number;
  };
  sessions?: unknown[];
  tasks?: unknown[];
  usage?: Record<string, unknown>;
  crons?: unknown[];
  skills?: unknown[];
  events?: unknown[];
  _meta?: {
    agent_id: string;
    name?: string;
    mode?: string;
    online?: boolean;
    last_update?: number;
    last_full_sync?: number;
  };
}

type EventHandler = (data: unknown) => void;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ConsoleClient {
  private ws: WebSocket | null = null;
  private url: string;
  private token: string;
  private _state: ConnectionState = 'disconnected';
  private _agents: AgentInfo[] = [];
  private _agentStates: Map<string, AgentState> = new Map();
  private _handlers: Map<string, Set<EventHandler>> = new Map();
  private _pendingRequests: Map<string, PendingRequest> = new Map();
  private _shouldReconnect = true;
  private _reconnectDelay = 1000;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  onStateChange?: (state: ConnectionState) => void;

  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }

  get state(): ConnectionState { return this._state; }
  get connected(): boolean { return this._state === 'connected'; }
  get agents(): AgentInfo[] { return this._agents; }

  private setState(state: ConnectionState) {
    if (this._state !== state) {
      this._state = state;
      this.onStateChange?.(state);
      this.emit('state', state);
    }
  }

  // ========== 连接 ==========

  connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) {
      return Promise.resolve();
    }

    this._shouldReconnect = true;
    this.setState('connecting');

    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(this.url);
      } catch (err) {
        this.setState('disconnected');
        reject(err);
        return;
      }

      const authTimeout = setTimeout(() => {
        reject(new Error('Auth timeout'));
        this.ws?.close();
      }, 15000);

      this.ws.onopen = () => {
        // 发认证
        this.ws!.send(JSON.stringify({
          type: 'auth',
          token: this.token,
        }));
      };

      this.ws.onmessage = (event) => {
        let msg: any;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        // 认证响应
        if (msg.type === 'auth.ok') {
          clearTimeout(authTimeout);
          this._agents = msg.agents || [];
          this._reconnectDelay = 1000;
          this.setState('connected');
          this.emit('agents', this._agents);
          resolve();
          return;
        }
        if (msg.type === 'auth.fail') {
          clearTimeout(authTimeout);
          this.setState('disconnected');
          reject(new Error(msg.reason || 'Auth failed'));
          return;
        }

        // 业务消息
        this.handleMessage(msg);
      };

      this.ws.onclose = () => {
        clearTimeout(authTimeout);
        this.handleDisconnect();
      };

      this.ws.onerror = (err) => {
        if (this._state === 'connecting') {
          clearTimeout(authTimeout);
          reject(err);
        }
      };
    });
  }

  private handleMessage(msg: any) {
    switch (msg.type) {
      case 'state.full': {
        const agentId = msg.agent_id;
        if (agentId) {
          this._agentStates.set(agentId, msg.data);
          this.emit('state.full', { agentId, data: msg.data });
          this.emit(`state.${agentId}`, msg.data);
        }
        break;
      }

      case 'update': {
        // StateStore 的增量更新
        const agentId = msg.agentId;
        if (agentId && msg.data) {
          this._agentStates.set(agentId, msg.data);
          this.emit('state.update', { agentId, type: msg.type, changed: msg.changed, data: msg.data });
          this.emit(`state.${agentId}`, msg.data);
        }
        break;
      }

      case 'event': {
        this.emit('event', msg);
        if (msg.agentId) {
          this.emit(`event.${msg.agentId}`, msg.event);
        }
        break;
      }

      case 'agent.status':
      case 'agent_status': {
        // Agent 上下线状态变更
        const agentId = msg.agentId || msg.agent_id;
        if (agentId) {
          const agent = this._agents.find(a => a.id === agentId);
          if (agent) {
            agent.mode = msg.mode || agent.mode;
            agent.online = msg.online ?? agent.online;
          }
          this.emit('agent.status', { agentId, ...msg });
        }
        break;
      }

      case 'command.result': {
        const pending = this._pendingRequests.get(msg.id);
        if (pending) {
          clearTimeout(pending.timer);
          this._pendingRequests.delete(msg.id);
          if (msg.ok) {
            pending.resolve(msg.payload);
          } else {
            pending.reject(new Error(msg.error || 'Command failed'));
          }
        }
        break;
      }

      case 'query.result': {
        const pending = this._pendingRequests.get(msg.id);
        if (pending) {
          clearTimeout(pending.timer);
          this._pendingRequests.delete(msg.id);
          if (msg.ok) {
            pending.resolve(msg.data);
          } else {
            pending.reject(new Error(msg.error || 'Query failed'));
          }
        }
        break;
      }
    }
  }

  private handleDisconnect() {
    const wasConnected = this._state === 'connected';
    this._rejectAllPending('Connection closed');

    if (this._shouldReconnect) {
      this.setState('reconnecting');
      this._reconnectTimer = setTimeout(() => {
        this.connect().catch(() => {
          this._reconnectDelay = Math.min(this._reconnectDelay * 1.5, 60000);
        });
      }, this._reconnectDelay);
    } else {
      this.setState('disconnected');
    }
  }

  disconnect() {
    this._shouldReconnect = false;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._rejectAllPending('Disconnected');
    this.ws?.close();
    this.ws = null;
    this.setState('disconnected');
  }

  // ========== 数据读取 ==========

  /** 获取某 agent 的最新状态 */
  getAgentState(agentId: string): AgentState | null {
    return this._agentStates.get(agentId) || null;
  }

  /** 查询某 agent 某个域的数据 */
  query<T = unknown>(agentId: string, domain?: string): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pendingRequests.delete(id);
        reject(new Error('Query timeout'));
      }, 15000);

      this._pendingRequests.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });

      this.send({
        type: 'query',
        id,
        agent_id: agentId,
        domain,
      });
    });
  }

  // ========== 指令发送 ==========

  /** 发送指令给某 agent */
  command<T = unknown>(agentId: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pendingRequests.delete(id);
        reject(new Error('Command timeout'));
      }, 30000);

      this._pendingRequests.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });

      this.send({
        type: 'command',
        id,
        agent_id: agentId,
        method,
        params,
      });
    });
  }

  // ========== 事件系统 ==========

  on(event: string, handler: EventHandler): () => void {
    if (!this._handlers.has(event)) {
      this._handlers.set(event, new Set());
    }
    this._handlers.get(event)!.add(handler);
    return () => this._handlers.get(event)?.delete(handler);
  }

  private emit(event: string, data?: unknown) {
    const handlers = this._handlers.get(event);
    if (handlers) {
      for (const handler of handlers) {
        try { handler(data); } catch { /* ignore */ }
      }
    }
  }

  // ========== 内部 ==========

  private send(data: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  private _rejectAllPending(reason: string) {
    for (const [id, pending] of this._pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this._pendingRequests.clear();
  }
}

// ========== 单例工厂 ==========

let _client: ConsoleClient | null = null;

export function getConsoleClient(): ConsoleClient {
  if (!_client) {
    const url = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('hubUrl')
        || process.env.NEXT_PUBLIC_HUB_URL
        || `ws://${window.location.hostname}:3900/ws/console`
      : 'ws://localhost:3900/ws/console';

    const token = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('token')
        || process.env.NEXT_PUBLIC_CONSOLE_TOKEN
        || 'console-token-change-me'
      : '';

    _client = new ConsoleClient(url, token);
  }
  return _client;
}
