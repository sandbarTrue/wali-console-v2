'use client';

import { useEffect, useRef, useState } from 'react';

type AgentRuntimeStatus = 'idle' | 'running' | 'error';

type AgentCard = {
  id: string;
  name: string;
  priority: number;
  enabled: boolean;
  cost: string;
  status: AgentRuntimeStatus;
  currentModel: string;
  currentTask: string;
  lastEvent?: string;
  lastUpdatedAt?: number;
};

type AgentStatusApiResponse = {
  agents: Array<{
    id: string;
    name: string;
    priority: number;
    enabled: boolean;
    cost: string;
  }>;
  config: {
    engines: unknown;
    model_routing: unknown;
    subagent_models: unknown;
  };
};

function statusMeta(s: AgentRuntimeStatus): { emoji: string; label: string; color: string } {
  switch (s) {
    case 'running':
      return { emoji: '🔵', label: 'running', color: 'text-blue-400' };
    case 'error':
      return { emoji: '🔴', label: 'error', color: 'text-red-400' };
    default:
      return { emoji: '🟢', label: 'idle', color: 'text-green-400' };
  }
}

function normalizeRuntimeStatus(v: unknown): AgentRuntimeStatus {
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  if (!s) return 'idle';
  if (s.includes('error') || s.includes('fail') || s.includes('crash')) return 'error';
  if (s.includes('run') || s.includes('busy') || s.includes('active') || s.includes('working')) return 'running';
  return 'idle';
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function pickString(...candidates: unknown[]): string {
  for (const c of candidates) {
    const s = asString(c);
    if (s) return s;
  }
  return '';
}

function inferEngineId(payload: Record<string, unknown>): string {
  const direct = pickString(
    payload.engine,
    payload.agent,
    payload.agentId,
    payload.agent_id,
    payload.executor,
    payload.executor_id
  );
  if (direct === 'coco' || direct === 'claude-code-sonnet' || direct === 'claude-code-opus') return direct;

  // 兼容常见 executor 命名
  if (direct === 'claude-code' || direct === 'claude') {
    const model = pickString(payload.model, payload.currentModel);
    const m = model.toLowerCase();
    if (m.includes('opus')) return 'claude-code-opus';
    if (m.includes('sonnet')) return 'claude-code-sonnet';
    return 'claude-code-sonnet';
  }
  if (direct === 'opus') return 'claude-code-opus';

  // fallback：通过 model 推断
  const model = pickString(payload.model, payload.currentModel);
  const m = model.toLowerCase();
  if (m.includes('opus')) return 'claude-code-opus';
  if (m.includes('sonnet')) return 'claude-code-sonnet';

  return direct; // 可能为空
}

function extractEventName(msg: Record<string, unknown>): string {
  const type = asString(msg.type);
  const event = asString(msg.event);
  if (type === 'event' && event) return event;
  return type || event;
}

function extractPayload(msg: Record<string, unknown>): Record<string, unknown> {
  const payload = asRecord(msg.payload);
  const data = asRecord(msg.data);
  return Object.keys(payload).length ? payload : Object.keys(data).length ? data : msg;
}

function pickTaskId(payload: Record<string, unknown>): string {
  return pickString(payload.taskId, payload.task_id, payload.task, payload.task_name, payload.title);
}

function deriveTierModels(modelRouting: unknown): { tier1: string; tier2: string; tier3: string } {
  const tiers = asRecord(asRecord(modelRouting).tiers);

  const collect = (prefix: string) => {
    const models: string[] = [];
    for (const [k, v] of Object.entries(tiers)) {
      if (!k.startsWith(prefix)) continue;
      const rec = asRecord(v);
      const arr = Array.isArray(rec.models) ? rec.models.filter((x) => typeof x === 'string') : [];
      models.push(...arr);
    }
    return models.join(', ') || '—';
  };

  return {
    tier1: collect('tier1'),
    tier2: collect('tier2'),
    tier3: collect('tier3'),
  };
}

export function AgentStatusPanel() {
  const [cards, setCards] = useState<AgentCard[]>([]);
  const [routing, setRouting] = useState<{ tier1: string; tier2: string; tier3: string }>({
    tier1: '—',
    tier2: '—',
    tier3: '—',
  });
  const [wsState, setWsState] = useState<'disconnected' | 'connecting' | 'connected' | 'reconnecting'>('disconnected');

  const wsRef = useRef<WebSocket | null>(null);
  const stopRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cardsRef = useRef<AgentCard[]>([]);
  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/agent-status', { cache: 'no-store' });
        const data = (await res.json()) as AgentStatusApiResponse;
        if (!res.ok) throw new Error((data as any)?.message || 'fetch failed');

        const initialCards: AgentCard[] = (data.agents || []).map((a) => ({
          id: a.id,
          name: a.name,
          priority: a.priority,
          enabled: a.enabled,
          cost: a.cost,
          status: 'idle',
          currentModel: '—',
          currentTask: '—',
        }));

        if (!cancelled) {
          setCards(initialCards);
          setRouting(deriveTierModels(data.config?.model_routing));
        }
      } catch {
        if (!cancelled) {
          // 保底：即使 API 失败，也展示固定三卡，避免页面空白
          setCards([
            { id: 'coco', name: 'Coco', priority: 1, enabled: true, cost: 'unknown', status: 'idle', currentModel: '—', currentTask: '—' },
            { id: 'claude-code-sonnet', name: 'Claude Code Sonnet', priority: 2, enabled: true, cost: 'unknown', status: 'idle', currentModel: '—', currentTask: '—' },
            { id: 'claude-code-opus', name: 'Claude Code Opus', priority: 3, enabled: true, cost: 'unknown', status: 'idle', currentModel: '—', currentTask: '—' },
          ]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    stopRef.current = false;

    const scheduleReconnect = () => {
      if (stopRef.current) return;
      if (reconnectTimerRef.current) return;
      setWsState((prev) => (prev === 'connected' ? 'reconnecting' : 'reconnecting'));
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, 3000);
    };

    const updateCard = (engineId: string, patch: Partial<AgentCard>) => {
      if (!engineId) return;
      setCards((prev) => {
        const idx = prev.findIndex((c) => c.id === engineId);
        if (idx < 0) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], ...patch, lastUpdatedAt: Date.now() };
        return next;
      });
    };

    const handleMessage = (raw: unknown) => {
      const msg = asRecord(raw);
      const eventName = extractEventName(msg);
      if (!eventName) return;

      const payload = extractPayload(msg);
      const engineId = inferEngineId(payload);
      const model = pickString(payload.model, payload.currentModel, payload.model_name);
      const taskId = pickTaskId(payload);

      if (eventName === 'agent.status' || eventName === 'agent_status') {
        updateCard(engineId, {
          status: normalizeRuntimeStatus(payload.status ?? payload.state ?? payload.mode),
          currentModel: model || '—',
          currentTask: taskId || '—',
          lastEvent: eventName,
        });
        return;
      }

      if (eventName === 'step.started') {
        updateCard(engineId, {
          status: 'running',
          currentModel: model || '—',
          currentTask: taskId || '—',
          lastEvent: eventName,
        });
        return;
      }

      if (eventName === 'step.completed') {
        const ok = payload.ok;
        const nextStatus = ok === false ? 'error' : normalizeRuntimeStatus(payload.status ?? payload.state) || 'idle';
        const prevTask = cardsRef.current.find((c) => c.id === engineId)?.currentTask;
        updateCard(engineId, {
          status: nextStatus,
          currentModel: model || '—',
          currentTask: (taskId && prevTask === taskId) ? '—' : (prevTask || '—'),
          lastEvent: eventName,
        });
        return;
      }
    };

    const connect = () => {
      if (stopRef.current) return;
      try {
        setWsState((prev) => (prev === 'disconnected' ? 'connecting' : 'reconnecting'));
        const ws = new WebSocket('ws://localhost:3851');
        wsRef.current = ws;

        ws.onopen = () => {
          if (stopRef.current) return;
          setWsState('connected');
        };

        ws.onmessage = (evt) => {
          if (stopRef.current) return;
          try {
            const parsed = JSON.parse(String(evt.data));
            handleMessage(parsed);
          } catch {
            // ignore non-json
          }
        };

        ws.onclose = () => {
          if (stopRef.current) return;
          setWsState('disconnected');
          scheduleReconnect();
        };

        ws.onerror = () => {
          // 某些浏览器会在 ws.onerror 后紧接 ws.onclose
          try { ws.close(); } catch {}
        };
      } catch {
        setWsState('disconnected');
        scheduleReconnect();
      }
    };

    connect();

    return () => {
      stopRef.current = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      try { wsRef.current?.close(); } catch {}
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="bg-[#0d1117] rounded-xl border border-[#30363d] p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span>🤖</span>
          <span className="font-semibold text-white text-sm">Agent 状态</span>
        </div>
        <div className="text-[11px] text-[#6e7681]">
          Event Bus WS: <span className={wsState === 'connected' ? 'text-green-400' : 'text-yellow-400'}>{wsState}</span>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        {cards.map((a) => {
          const st = statusMeta(a.status);
          return (
            <div
              key={a.id}
              className="flex-1 bg-[#161b22] rounded-lg border border-[#21262d] p-3 min-w-[220px]"
            >
              <div className="flex items-center justify-between">
                <div className="text-sm text-white font-medium truncate" title={a.id}>{a.name}</div>
                <span className="text-[10px] px-2 py-0.5 rounded border bg-[#0d1117] border-[#30363d] text-[#8b949e] shrink-0">
                  P{a.priority}
                </span>
              </div>

              <div className="mt-2 flex items-center justify-between gap-2">
                <div className={`text-xs ${st.color}`}>
                  {st.emoji} {st.label}
                </div>
                <div className="text-[10px] text-[#6e7681]">
                  {a.enabled ? `enabled · ${a.cost}` : 'disabled'}
                </div>
              </div>

              <div className="mt-2 text-[11px] text-[#8b949e]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6e7681]">模型</span>
                  <span className="text-white truncate" title={a.currentModel}>{a.currentModel || '—'}</span>
                </div>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <span className="text-[#6e7681]">任务</span>
                  <span className="text-white truncate" title={a.currentTask}>{a.currentTask || '—'}</span>
                </div>
              </div>

              <div className="mt-3 pt-3 border-t border-[#21262d] text-[10px] text-[#6e7681] space-y-1">
                <div className="truncate" title={routing.tier1}>tier1: {routing.tier1}</div>
                <div className="truncate" title={routing.tier2}>tier2: {routing.tier2}</div>
                <div className="truncate" title={routing.tier3}>tier3: {routing.tier3}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
