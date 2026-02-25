'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { GatewayClient, ConnectionState, GatewayClientOptions } from './gateway-client';

// Types for Gateway data
export interface HealthSnapshot {
  uptime: number;
  memory: { used: number; total: number };
  connections: number;
  lastUpdate: string;
}

export interface GatewayContextValue {
  client: GatewayClient | null;
  state: ConnectionState;
  connected: boolean;
  health: HealthSnapshot | null;
  request: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;
}

const GatewayContext = createContext<GatewayContextValue | null>(null);

// Helper to get URL params
function getUrlParams(): { gatewayUrl?: string; token?: string } {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  return {
    gatewayUrl: params.get('gatewayUrl') || undefined,
    token: params.get('token') || undefined,
  };
}

interface GatewayProviderProps {
  children: React.ReactNode;
  url?: string;
  token?: string;
}

export function GatewayProvider({ children, url, token }: GatewayProviderProps) {
  const [client, setClient] = useState<GatewayClient | null>(null);
  const [state, setState] = useState<ConnectionState>('disconnected');
  const [health, setHealth] = useState<HealthSnapshot | null>(null);

  useEffect(() => {
    // Get URL params or use props
    const urlParams = getUrlParams();
    const finalUrl = urlParams.gatewayUrl || url || process.env.NEXT_PUBLIC_GATEWAY_URL;
    const finalToken = urlParams.token || token || process.env.NEXT_PUBLIC_GATEWAY_TOKEN;

    // Only connect if explicitly configured (URL param or env var)
    // Don't auto-connect to localhost — breaks remote deployments
    if (!finalUrl) {
      setState('disconnected');
      return;
    }

    const options: GatewayClientOptions = {
      url: finalUrl,
      token: finalToken || 'my-secret-token-123',
    };

    const gwClient = new GatewayClient(options);

    // Set up state change handler
    gwClient.onStateChange = (newState) => {
      setState(newState);
    };

    // Set up health event handler
    gwClient.on('health', (payload) => {
      setHealth(payload as HealthSnapshot);
    });

    setClient(gwClient);

    // Connect
    gwClient.connect().catch((err) => {
      console.error('[GatewayProvider] Connection failed:', err);
    });

    return () => {
      gwClient.disconnect();
    };
  }, [url, token]);

  const request = useCallback(async <T = unknown,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    if (!client) {
      throw new Error('Gateway client not initialized');
    }
    return client.request<T>(method, params);
  }, [client]);

  const value: GatewayContextValue = {
    client,
    state,
    connected: state === 'connected',
    health,
    request,
  };

  return (
    <GatewayContext.Provider value={value}>
      {children}
    </GatewayContext.Provider>
  );
}

/**
 * Hook to access Gateway client
 */
export function useGateway(): GatewayContextValue {
  const context = useContext(GatewayContext);
  if (!context) {
    throw new Error('useGateway must be used within a GatewayProvider');
  }
  return context;
}

/**
 * Hook for fetching and caching data from Gateway RPC methods
 */
export function useGatewayData<T = unknown>(
  method: string | null,
  params: Record<string, unknown> = {},
  options: { autoRefresh?: boolean; refreshInterval?: number } = {}
): { data: T | null; loading: boolean; error: Error | null; refresh: () => void } {
  const { client, connected } = useGateway();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const mountedRef = useRef(true);

  const fetchData = useCallback(async () => {
    if (!method || !client || !connected) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const result = await client.request<T>(method, params);
      if (mountedRef.current) {
        setData(result);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [method, client, connected, params]);

  // Fetch on mount and when connected changes
  useEffect(() => {
    mountedRef.current = true;
    fetchData();

    // Set up auto-refresh if enabled
    let interval: NodeJS.Timeout | null = null;
    if (options.autoRefresh && options.refreshInterval) {
      interval = setInterval(fetchData, options.refreshInterval);
    }

    return () => {
      mountedRef.current = false;
      if (interval) clearInterval(interval);
    };
  }, [fetchData, options.autoRefresh, options.refreshInterval]);

  // Refresh on reconnect
  useEffect(() => {
    if (connected && method) {
      fetchData();
    }
  }, [connected, method, fetchData]);

  return { data, loading, error, refresh: fetchData };
}

/**
 * Hook for subscribing to Gateway events
 */
export function useGatewayEvent<T = unknown>(
  event: string,
  handler: (payload: T) => void
): void {
  const { client } = useGateway();

  useEffect(() => {
    if (!client) return;

    const unsubscribe = client.on(event, (payload) => {
      handler(payload as T);
    });

    return unsubscribe;
  }, [client, event, handler]);
}

/**
 * Hook to get connection state with readable label
 */
export function useConnectionState(): {
  state: ConnectionState;
  connected: boolean;
  label: string;
  color: string;
} {
  const { state, connected } = useGateway();

  const stateMap: Record<ConnectionState, { label: string; color: string }> = {
    disconnected: { label: '离线模式', color: 'text-[#6e7681]' },
    connecting: { label: '连接中...', color: 'text-yellow-400' },
    authenticating: { label: '认证中...', color: 'text-yellow-400' },
    connected: { label: '已连接', color: 'text-green-400' },
    reconnecting: { label: '离线模式', color: 'text-[#6e7681]' },
  };

  return {
    state,
    connected,
    ...stateMap[state],
  };
}
