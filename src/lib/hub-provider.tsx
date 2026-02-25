'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { getHubInstances, getHubSnapshot, HubInstance, HubSnapshot } from './hub-api';

const DEFAULT_INSTANCE = 'wali-bytedance';
const POLL_INTERVAL = 30000; // 30 seconds

export interface HubContextValue {
  instances: HubInstance[];
  snapshot: HubSnapshot | null;
  connected: boolean;
  loading: boolean;
  lastUpdate: string | null;
  instanceId: string;
  error: string | null;
  refresh: () => Promise<void>;
}

const HubContext = createContext<HubContextValue | null>(null);

interface HubProviderProps {
  children: React.ReactNode;
  instanceId?: string;
}

export function HubProvider({ children, instanceId }: HubProviderProps) {
  const effectiveId = instanceId || DEFAULT_INSTANCE;
  const [instances, setInstances] = useState<HubInstance[]>([]);
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const [instList, snap] = await Promise.all([
        getHubInstances().catch(() => []),
        getHubSnapshot(effectiveId),
      ]);

      setInstances(instList);
      if (snap) {
        setSnapshot(snap);
        setLastUpdate(new Date().toISOString());
        setConnected(true);
        setError(null);
      } else {
        setError('No snapshot data');
        // Keep old snapshot if we had one
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      setConnected(false);
    } finally {
      setLoading(false);
    }
  }, [effectiveId]);

  const refresh = useCallback(async () => {
    setLoading(true);
    await fetchData();
  }, [fetchData]);

  useEffect(() => {
    fetchData();
    intervalRef.current = setInterval(fetchData, POLL_INTERVAL);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [fetchData]);

  return (
    <HubContext.Provider value={{
      instances,
      snapshot,
      connected,
      loading,
      lastUpdate,
      instanceId: effectiveId,
      error,
      refresh,
    }}>
      {children}
    </HubContext.Provider>
  );
}

export function useHub() {
  const ctx = useContext(HubContext);
  if (!ctx) throw new Error('useHub must be used within HubProvider');
  return ctx;
}

// Hook that tries Hub data when Gateway is disconnected
export function useHubFallback(gatewayConnected: boolean) {
  const hub = useHub();
  return {
    ...hub,
    shouldUseHub: !gatewayConnected && hub.connected,
    dataSource: gatewayConnected ? 'gateway' as const : (hub.connected ? 'hub' as const : 'none' as const),
  };
}
