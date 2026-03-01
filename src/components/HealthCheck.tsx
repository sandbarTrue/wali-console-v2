'use client';

import { useEffect, useMemo, useState } from 'react';

import Card from '@/components/Card';
import type { HealthStatus, ServiceHealth } from '@/types';

type LoadState = {
  loading: boolean;
  error: string | null;
  data: HealthStatus | null;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isServiceHealth(v: unknown): v is ServiceHealth {
  if (!isRecord(v)) return false;
  if (typeof v.name !== 'string') return false;
  if (v.status !== 'up' && v.status !== 'down' && v.status !== 'slow') return false;
  if (v.latency_ms !== undefined && typeof v.latency_ms !== 'number') return false;
  if (v.error !== undefined && typeof v.error !== 'string') return false;
  return true;
}

function isHealthStatus(v: unknown): v is HealthStatus {
  if (!isRecord(v)) return false;
  if (!Array.isArray(v.services)) return false;
  if (!v.services.every(isServiceHealth)) return false;
  if (v.overall !== 'healthy' && v.overall !== 'degraded' && v.overall !== 'down') return false;
  if (typeof v.checked_at !== 'string') return false;
  return true;
}

function statusBadge(status: ServiceHealth['status']): { text: string; className: string } {
  switch (status) {
    case 'up':
      return { text: 'UP', className: 'bg-green-500/15 text-green-400 border-green-500/30' };
    case 'slow':
      return { text: 'SLOW', className: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' };
    case 'down':
      return { text: 'DOWN', className: 'bg-red-500/15 text-red-400 border-red-500/30' };
    default:
      return { text: 'UNKNOWN', className: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
  }
}

function overallBadge(overall: HealthStatus['overall']): { text: string; className: string } {
  switch (overall) {
    case 'healthy':
      return { text: '健康', className: 'bg-green-500/15 text-green-400 border-green-500/30' };
    case 'degraded':
      return { text: '降级', className: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' };
    case 'down':
      return { text: '故障', className: 'bg-red-500/15 text-red-400 border-red-500/30' };
    default:
      return { text: '未知', className: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
  }
}

async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch('/api/health', { cache: 'no-store' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`http_${res.status}${text ? `: ${text}` : ''}`);
  }
  const data: unknown = await res.json();
  if (!isHealthStatus(data)) {
    throw new Error('invalid_health_payload');
  }
  return data;
}

export default function HealthCheck() {
  const [state, setState] = useState<LoadState>({ loading: true, error: null, data: null });
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number>(Date.now());

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const data = await fetchHealth();
        if (cancelled) return;
        setState({ loading: false, error: null, data });
        setLastUpdatedAt(Date.now());
      } catch (e) {
        if (cancelled) return;
        setState({ loading: false, error: String(e), data: null });
      }
    }

    load();
    const timer = setInterval(load, 30_000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const overall = state.data?.overall ?? 'down';
  const overallUi = overallBadge(overall);

  const summary = useMemo(() => {
    const services = state.data?.services ?? [];
    const up = services.filter((s) => s.status === 'up').length;
    const slow = services.filter((s) => s.status === 'slow').length;
    const down = services.filter((s) => s.status === 'down').length;
    return { total: services.length, up, slow, down };
  }, [state.data]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-white">🏥 系统健康检查</h1>
          <p className="text-sm text-[#8b949e] mt-1">自动每 30 秒刷新</p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-xs px-2 py-1 rounded border ${overallUi.className}`}>{overallUi.text}</span>
          <span className="text-[11px] text-[#6e7681]">
            上次刷新：{new Date(lastUpdatedAt).toLocaleTimeString('zh-CN')}
          </span>
        </div>
      </div>

      {state.loading && (
        <div className="flex items-center gap-2 text-sm text-[#8b949e]">
          <div className="w-4 h-4 border-2 border-purple-500 border-t-transparent rounded-full animate-spin" />
          <span>检查中...</span>
        </div>
      )}

      {state.error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-sm text-red-300">
          请求失败：{state.error}
        </div>
      )}

      {state.data && (
        <div className="text-xs text-[#8b949e]">
          统计：{summary.total} 项（UP {summary.up} / SLOW {summary.slow} / DOWN {summary.down}） ·
          检查时间：{new Date(state.data.checked_at).toLocaleString('zh-CN')}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {(state.data?.services ?? []).map((svc) => {
          const badge = statusBadge(svc.status);
          const latency = typeof svc.latency_ms === 'number' ? `${Math.round(svc.latency_ms)}ms` : '—';
          return (
            <Card key={svc.name} hover={false} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">{svc.name}</div>
                  <div className="text-[11px] text-[#6e7681] mt-1">延迟：{latency}</div>
                </div>
                <span className={`text-[10px] px-2 py-0.5 rounded border shrink-0 ${badge.className}`}>{badge.text}</span>
              </div>

              {svc.error && (
                <div className="mt-3 text-[11px] text-red-300 bg-red-500/10 border border-red-500/20 rounded px-2 py-1 break-words">
                  {svc.error}
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}

