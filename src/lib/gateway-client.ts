/**
 * OpenClaw Gateway WebSocket Client
 *
 * Protocol:
 * - Handshake: connect.challenge event -> connect request -> hello-ok response
 * - RPC: request/response with id matching
 * - Events: server-pushed events
 */

export type ConnectionState = 'disconnected' | 'connecting' | 'authenticating' | 'connected' | 'reconnecting';

export interface GatewayClientOptions {
  url?: string;
  token?: string;
  requestTimeout?: number;
  reconnectDelay?: number;
  maxReconnectDelay?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface GatewayEvent {
  type: 'event';
  event: string;
  payload: unknown;
}

interface GatewayRequest {
  type: 'req';
  id: string;
  method: string;
  params: Record<string, unknown>;
}

interface GatewayResponse {
  type: 'res';
  id: string;
  ok: boolean;
  payload?: unknown;
  error?: string;
}

type GatewayMessage = GatewayEvent | GatewayRequest | GatewayResponse;

type EventHandler = (payload: unknown) => void;

const DEFAULT_URL = 'ws://127.0.0.1:18789';
const DEFAULT_TOKEN = 'my-secret-token-123';
const REQUEST_TIMEOUT = 30000;
const RECONNECT_DELAY = 5000;
const MAX_RECONNECT_DELAY = 120000;

export class GatewayClient {
  private ws: WebSocket | null = null;
  private url: string;
  private token: string;
  private requestTimeout: number;
  private reconnectDelay: number;
  private maxReconnectDelay: number;
  private currentReconnectDelay: number;

  private _state: ConnectionState = 'disconnected';
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private eventHandlers: Map<string, Set<EventHandler>> = new Map();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private shouldReconnect = true;

  constructor(options: GatewayClientOptions = {}) {
    this.url = options.url || DEFAULT_URL;
    this.token = options.token || DEFAULT_TOKEN;
    this.requestTimeout = options.requestTimeout ?? REQUEST_TIMEOUT;
    this.reconnectDelay = options.reconnectDelay ?? RECONNECT_DELAY;
    this.maxReconnectDelay = options.maxReconnectDelay ?? MAX_RECONNECT_DELAY;
    this.currentReconnectDelay = this.reconnectDelay;
  }

  get state(): ConnectionState {
    return this._state;
  }

  get connected(): boolean {
    return this._state === 'connected';
  }

  // State change callback
  onStateChange?: (state: ConnectionState) => void;

  private setState(state: ConnectionState): void {
    if (this._state !== state) {
      this._state = state;
      this.onStateChange?.(state);
    }
  }

  /**
   * Connect to Gateway WebSocket
   */
  async connect(): Promise<void> {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.shouldReconnect = true;
    this.setState('connecting');

    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(this.url);

        this.ws.onopen = () => {
          // Wait for challenge event
          this.setState('authenticating');
        };

        this.ws.onmessage = (event) => {
          try {
            const msg: GatewayMessage = JSON.parse(event.data);
            this.handleMessage(msg, resolve);
          } catch (e) {
            console.error('[GatewayClient] Failed to parse message:', e);
          }
        };

        this.ws.onerror = (error) => {
          console.error('[GatewayClient] WebSocket error:', error);
          reject(error);
        };

        this.ws.onclose = () => {
          this.handleDisconnect();
        };
      } catch (error) {
        this.setState('disconnected');
        reject(error);
      }
    });
  }

  /**
   * Handle incoming message
   */
  private handleMessage(msg: GatewayMessage, connectResolve?: () => void): void {
    // Event from server
    if (msg.type === 'event') {
      if (msg.event === 'connect.challenge') {
        // Respond to challenge with connect request
        this.handleChallenge(msg.payload as { nonce: string; ts: number }, connectResolve);
      } else {
        // Dispatch to event handlers
        this.dispatchEvent(msg.event, msg.payload);
      }
      return;
    }

    // Response to our request
    if (msg.type === 'res') {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.id);
        if (msg.ok) {
          pending.resolve(msg.payload);
        } else {
          pending.reject(new Error(msg.error || 'Request failed'));
        }
      }
      return;
    }
  }

  /**
   * Handle challenge event - send connect request
   */
  private handleChallenge(challenge: { nonce: string; ts: number }, resolve?: () => void): void {
    const connectReq: GatewayRequest = {
      type: 'req',
      id: crypto.randomUUID(),
      method: 'connect',
      params: {
        minProtocol: 3,
        maxProtocol: 3,
        client: {
          id: 'wali-console',
          version: '1.0.0',
          platform: 'web',
          mode: 'operator',
        },
        role: 'operator',
        scopes: ['operator.read', 'operator.write'],
        caps: [],
        commands: [],
        permissions: {},
        auth: { token: this.token },
        locale: 'zh-CN',
        nonce: challenge.nonce,
        ts: challenge.ts,
      },
    };

    // Store resolve for hello-ok response
    const originalHandler = this.ws?.onmessage;
    this.ws!.onmessage = (event) => {
      try {
        const msg: GatewayMessage = JSON.parse(event.data);
        if (msg.type === 'res' && msg.id === connectReq.id) {
          if (msg.ok && (msg.payload as { type?: string })?.type === 'hello-ok') {
            this.setState('connected');
            this.currentReconnectDelay = this.reconnectDelay;
            resolve?.();
          } else {
            const errMsg = (msg.payload as { error?: string })?.error || msg.error || 'Authentication failed';
            console.error('[GatewayClient] Auth failed:', errMsg);
            this.setState('disconnected');
          }
        } else {
          // Handle other messages normally
          this.handleMessage(msg);
        }
      } catch (e) {
        console.error('[GatewayClient] Failed to parse message:', e);
      }
    };

    this.ws?.send(JSON.stringify(connectReq));
  }

  /**
   * Handle WebSocket disconnect
   */
  private handleDisconnect(): void {
    this.ws = null;

    // Reject all pending requests
    this.pendingRequests.forEach((pending, id) => {
      clearTimeout(pending.timer);
      pending.reject(new Error('Connection closed'));
      this.pendingRequests.delete(id);
    });

    // Attempt reconnect
    if (this.shouldReconnect) {
      this.setState('reconnecting');
      this.reconnectTimer = setTimeout(() => {
        this.connect().catch(() => {
          // Exponential backoff
          this.currentReconnectDelay = Math.min(
            this.currentReconnectDelay * 1.5,
            this.maxReconnectDelay
          );
        });
      }, this.currentReconnectDelay);
    } else {
      this.setState('disconnected');
    }
  }

  /**
   * Disconnect from Gateway
   */
  disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setState('disconnected');
  }

  /**
   * Send RPC request
   */
  async request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Not connected');
    }

    const id = crypto.randomUUID();
    const req: GatewayRequest = {
      type: 'req',
      id,
      method,
      params,
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error('Request timeout'));
      }, this.requestTimeout);

      this.pendingRequests.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });

      this.ws!.send(JSON.stringify(req));
    });
  }

  /**
   * Subscribe to event
   */
  on(event: string, handler: EventHandler): () => void {
    if (!this.eventHandlers.has(event)) {
      this.eventHandlers.set(event, new Set());
    }
    this.eventHandlers.get(event)!.add(handler);

    // Return unsubscribe function
    return () => {
      this.eventHandlers.get(event)?.delete(handler);
    };
  }

  /**
   * Unsubscribe from event
   */
  off(event: string, handler: EventHandler): void {
    this.eventHandlers.get(event)?.delete(handler);
  }

  /**
   * Dispatch event to handlers
   */
  private dispatchEvent(event: string, payload: unknown): void {
    const handlers = this.eventHandlers.get(event);
    if (handlers) {
      handlers.forEach((handler) => {
        try {
          handler(payload);
        } catch (e) {
          console.error(`[GatewayClient] Event handler error (${event}):`, e);
        }
      });
    }
  }

  /**
   * Update connection settings
   */
  updateSettings(url?: string, token?: string): void {
    if (url) this.url = url;
    if (token) this.token = token;
  }
}

// Singleton instance for easy access
let _client: GatewayClient | null = null;

export function getGatewayClient(options?: GatewayClientOptions): GatewayClient {
  if (!_client) {
    _client = new GatewayClient(options);
  }
  return _client;
}

export function resetGatewayClient(): void {
  if (_client) {
    _client.disconnect();
    _client = null;
  }
}
