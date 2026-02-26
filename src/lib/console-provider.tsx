'use client';

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { ConsoleClient, ConnectionState, AgentInfo, AgentState, getConsoleClient } from './console-client';

// ========== Context ==========

export interface ConsoleContextValue {
  client: ConsoleClient | null;
  state: ConnectionState;
  connected: boolean;
  agents: AgentInfo[];
  /** 获取某 agent 的实时状态 */
  getState: (agentId: string) => AgentState | null;
  /** 发送指令 */
  command: <T = unknown>(agentId: string, method: string, params?: Record<string, unknown>) => Promise<T>;
  /** 查询数据 */
  query: <T = unknown>(agentId: string, domain?: string) => Promise<T>;
}

const ConsoleContext = createContext<ConsoleContextValue | null>(null);

// ========== Provider ==========

export function ConsoleProvider({ children }: { children: React.ReactNode }) {
  const [client, setClient] = useState<ConsoleClient | null>(null);
  const [state, setState] = useState<ConnectionState>('disconnected');
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [, forceUpdate] = useState(0); // 用于触发重新渲染

  useEffect(() => {
    const c = getConsoleClient();

    c.onStateChange = (newState) => setState(newState);

    // 监听 agent 列表更新
    const offAgents = c.on('agents', (data) => {
      setAgents(data as AgentInfo[]);
    });

    // 监听 agent 状态变更 → 触发重新渲染
    const offStatus = c.on('agent.status', () => {
      setAgents([...c.agents]);
    });

    // 监听数据更新 → 触发重新渲染
    const offUpdate = c.on('state.full', () => forceUpdate(n => n + 1));
    const offDelta = c.on('state.update', () => forceUpdate(n => n + 1));

    setClient(c);
    c.connect().catch((err) => {
      console.error('[ConsoleProvider] Connection failed:', err.message);
    });

    return () => {
      offAgents();
      offStatus();
      offUpdate();
      offDelta();
      c.disconnect();
    };
  }, []);

  const getState = useCallback((agentId: string) => {
    return client?.getAgentState(agentId) || null;
  }, [client]);

  const command = useCallback(async <T = unknown,>(
    agentId: string, method: string, params: Record<string, unknown> = {}
  ): Promise<T> => {
    if (!client) throw new Error('Not connected');
    return client.command<T>(agentId, method, params);
  }, [client]);

  const query = useCallback(async <T = unknown,>(
    agentId: string, domain?: string
  ): Promise<T> => {
    if (!client) throw new Error('Not connected');
    return client.query<T>(agentId, domain);
  }, [client]);

  const value: ConsoleContextValue = {
    client,
    state,
    connected: state === 'connected',
    agents,
    getState,
    command,
    query,
  };

  return (
    <ConsoleContext.Provider value={value}>
      {children}
    </ConsoleContext.Provider>
  );
}

// ========== Hooks ==========

/** 获取 Console 上下文 */
export function useConsole(): ConsoleContextValue {
  const ctx = useContext(ConsoleContext);
  if (!ctx) throw new Error('useConsole must be used within ConsoleProvider');
  return ctx;
}

/** 获取某 agent 的实时状态 */
export function useAgentState(agentId: string): AgentState | null {
  const { client } = useConsole();
  const [state, setState] = useState<AgentState | null>(null);

  useEffect(() => {
    if (!client) return;

    // 初始值
    setState(client.getAgentState(agentId));

    // 监听更新
    const off = client.on(`state.${agentId}`, (data) => {
      setState(data as AgentState);
    });

    return off;
  }, [client, agentId]);

  return state;
}

/** 获取连接状态的友好展示 */
export function useConsoleStatus(): {
  state: ConnectionState;
  connected: boolean;
  label: string;
  color: string;
} {
  const { state, connected } = useConsole();

  const map: Record<ConnectionState, { label: string; color: string }> = {
    disconnected: { label: '离线', color: 'text-[#6e7681]' },
    connecting: { label: '连接中...', color: 'text-yellow-400' },
    connected: { label: '已连接', color: 'text-green-400' },
    reconnecting: { label: '重连中...', color: 'text-yellow-400' },
  };

  return { state, connected, ...map[state] };
}

/** 获取 agent 列表 */
export function useAgents(): AgentInfo[] {
  const { agents } = useConsole();
  return agents;
}
