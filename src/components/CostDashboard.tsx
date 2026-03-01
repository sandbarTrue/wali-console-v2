'use client';

import { useEffect, useMemo, useState } from 'react';
import Card from '@/components/Card';
import type { BudgetSummary, BudgetTask } from '@/types';

type BudgetsResponse = {
  tasks: BudgetTask[];
  summary: BudgetSummary;
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isBudgetsResponse(v: unknown): v is BudgetsResponse {
  if (!isObject(v)) return false;
  if (!Array.isArray(v.tasks)) return false;
  if (!isObject(v.summary)) return false;
  return true;
}

function formatInt(n: number): string {
  return Math.round(n).toLocaleString();
}

function usageColor(pct: number): { text: string; bar: string; badge: string } {
  if (pct >= 100) return { text: 'text-red-400', bar: 'bg-red-500', badge: 'bg-red-500/15 text-red-400 border-red-500/30' };
  if (pct >= 80) return { text: 'text-yellow-400', bar: 'bg-yellow-500', badge: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' };
  return { text: 'text-green-400', bar: 'bg-green-500', badge: 'bg-green-500/15 text-green-400 border-green-500/30' };
}

const MODEL_LABELS: Record<string, string> = {
  'gpt-5.2': 'GPT-5.2',
  'deepseek-v3.2': 'DeepSeek V3.2',
  'kimi-k2.5': 'Kimi K2.5',
};

const MODEL_COLORS: Record<string, string> = {
  'gpt-5.2': '#a855f7',
  'deepseek-v3.2': '#22c55e',
  'kimi-k2.5': '#06b6d4',
  other: '#6b7280',
};

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export default function CostDashboard() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<BudgetsResponse>({
    tasks: [],
    summary: { totalBudget: 0, totalUsed: 0, totalRemaining: 0, modelBreakdown: {} },
  });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        setLoading(true);
        setError(null);
        const res = await fetch('/api/budgets', { cache: 'no-store' });
        const json: unknown = await res.json();
        if (!cancelled) {
          if (res.ok && isBudgetsResponse(json)) {
            setData(json);
          } else {
            setData({ tasks: [], summary: { totalBudget: 0, totalUsed: 0, totalRemaining: 0, modelBreakdown: {} } });
            setError(`预算数据加载失败（HTTP ${res.status}）`);
          }
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setData({ tasks: [], summary: { totalBudget: 0, totalUsed: 0, totalRemaining: 0, modelBreakdown: {} } });
          setError(e instanceof Error ? e.message : '预算数据加载失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, []);

  const overall = useMemo(() => {
    const pct = data.summary.totalBudget > 0 ? (data.summary.totalUsed / data.summary.totalBudget) * 100 : 0;
    return {
      pct,
      color: usageColor(pct),
    };
  }, [data.summary.totalBudget, data.summary.totalUsed]);

  const modelStats = useMemo(() => {
    const totalUsed = data.summary.totalUsed;
    const breakdown = data.summary.modelBreakdown;

    const pick = (key: string) => breakdown[key] ?? 0;
    const base = [
      { key: 'gpt-5.2', label: MODEL_LABELS['gpt-5.2'], tokens: pick('gpt-5.2'), color: MODEL_COLORS['gpt-5.2'] },
      { key: 'deepseek-v3.2', label: MODEL_LABELS['deepseek-v3.2'], tokens: pick('deepseek-v3.2'), color: MODEL_COLORS['deepseek-v3.2'] },
      { key: 'kimi-k2.5', label: MODEL_LABELS['kimi-k2.5'], tokens: pick('kimi-k2.5'), color: MODEL_COLORS['kimi-k2.5'] },
    ];

    const known = new Set(base.map(b => b.key));
    const otherTokens = Object.entries(breakdown)
      .filter(([k]) => !known.has(k))
      .reduce((s, [, v]) => s + v, 0);

    const all = otherTokens > 0
      ? [...base, { key: 'other', label: '其他', tokens: otherTokens, color: MODEL_COLORS.other }]
      : base;

    return all
      .map(m => ({
        ...m,
        pct: totalUsed > 0 ? (m.tokens / totalUsed) * 100 : 0,
      }))
      .sort((a, b) => b.tokens - a.tokens);
  }, [data.summary.modelBreakdown, data.summary.totalUsed]);

  const trend = useMemo(() => {
    const days = 14;
    const today = new Date();
    const byDay: Record<string, number> = {};

    for (const t of data.tasks) {
      for (const r of t.records) {
        const d = new Date(r.timestamp);
        if (Number.isNaN(d.getTime())) continue;
        const key = isoDay(d);
        byDay[key] = (byDay[key] ?? 0) + r.tokens;
      }
    }

    const series: { day: string; label: string; tokens: number }[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setUTCDate(today.getUTCDate() - i);
      const key = isoDay(d);
      series.push({
        day: key,
        label: key.slice(5),
        tokens: byDay[key] ?? 0,
      });
    }

    const maxVal = Math.max(1, ...series.map(s => s.tokens));
    return { series, maxVal };
  }, [data.tasks]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[40vh]">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#8b949e] text-sm">加载预算数据中...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-yellow-500/10 border border-yellow-500/30 text-yellow-300 text-sm rounded-lg px-4 py-3">
          {error}
        </div>
      )}

      <Card hover={false}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">💰 总览</h2>
          <span className={`text-xs px-2 py-0.5 rounded-full border ${overall.color.badge}`}>
            {overall.pct.toFixed(1)}%
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-[#0d1117] rounded-lg p-4 border border-[#21262d]">
            <div className="text-xs text-[#6e7681]">总预算</div>
            <div className="text-2xl font-bold text-white mt-1">{formatInt(data.summary.totalBudget)}</div>
          </div>
          <div className="bg-[#0d1117] rounded-lg p-4 border border-[#21262d]">
            <div className="text-xs text-[#6e7681]">已消耗</div>
            <div className={`text-2xl font-bold mt-1 ${overall.color.text}`}>{formatInt(data.summary.totalUsed)}</div>
          </div>
          <div className="bg-[#0d1117] rounded-lg p-4 border border-[#21262d]">
            <div className="text-xs text-[#6e7681]">剩余</div>
            <div className="text-2xl font-bold text-white mt-1">{formatInt(data.summary.totalRemaining)}</div>
          </div>
        </div>

        <div className="mt-4">
          <div className="flex justify-between text-xs text-[#8b949e] mb-1">
            <span>预算使用进度</span>
            <span>{formatInt(data.summary.totalUsed)} / {formatInt(data.summary.totalBudget)}</span>
          </div>
          <div className="w-full h-2.5 bg-[#21262d] rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${overall.color.bar}`}
              style={{ width: `${Math.min(100, overall.pct)}%` }}
            />
          </div>
        </div>
      </Card>

      <Card hover={false}>
        <h2 className="text-lg font-semibold text-white mb-4">🧠 按模型分布</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {modelStats.map(m => (
            <div key={m.key} className="bg-[#0d1117] rounded-lg p-4 border border-[#21262d]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: m.color }} />
                  <span className="text-sm font-medium text-white">{m.label}</span>
                </div>
                <span className="text-xs text-[#6e7681]">{m.pct.toFixed(1)}%</span>
              </div>
              <div className="text-xl font-bold text-white mt-2">{formatInt(m.tokens)}</div>
              <div className="mt-2 w-full h-2 bg-[#21262d] rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{ width: `${Math.min(100, m.pct)}%`, backgroundColor: m.color }}
                />
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card hover={false}>
        <h2 className="text-lg font-semibold text-white mb-4">📋 按任务</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[#6e7681] border-b border-[#21262d]">
                <th className="text-left py-2 px-3 font-medium">任务</th>
                <th className="text-left py-2 px-3 font-medium">模型</th>
                <th className="text-right py-2 px-3 font-medium">预算</th>
                <th className="text-right py-2 px-3 font-medium">已用</th>
                <th className="text-right py-2 px-3 font-medium">剩余</th>
                <th className="text-right py-2 px-3 font-medium">使用率</th>
                <th className="text-right py-2 px-3 font-medium">状态</th>
              </tr>
            </thead>
            <tbody>
              {data.tasks.length === 0 && (
                <tr>
                  <td className="py-4 px-3 text-[#8b949e]" colSpan={7}>暂无任务预算数据</td>
                </tr>
              )}
              {data.tasks.map(t => {
                const pct = t.budget > 0 ? (t.used / t.budget) * 100 : 0;
                const c = usageColor(pct);
                return (
                  <tr key={t.taskId} className="border-b border-[#161b22] hover:bg-[#161b22]">
                    <td className="py-3 px-3 text-white font-medium whitespace-nowrap">{t.taskId}</td>
                    <td className="py-3 px-3 text-[#8b949e] whitespace-nowrap">{MODEL_LABELS[t.model] ?? t.model}</td>
                    <td className="py-3 px-3 text-right text-white">{formatInt(t.budget)}</td>
                    <td className={`py-3 px-3 text-right font-bold ${c.text}`}>{formatInt(t.used)}</td>
                    <td className="py-3 px-3 text-right text-[#8b949e]">{formatInt(t.remaining)}</td>
                    <td className={`py-3 px-3 text-right font-medium ${c.text}`}>{pct.toFixed(1)}%</td>
                    <td className="py-3 px-3 text-right">
                      <span className={`text-[10px] px-2 py-0.5 rounded-full border ${c.badge}`}>
                        {t.status === 'exceeded' ? '超支' : t.status === 'warning' ? '预警' : '正常'}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card hover={false}>
        <h2 className="text-lg font-semibold text-white mb-4">📈 趋势（近 14 天）</h2>
        <div className="flex items-end gap-2 h-32">
          {trend.series.map((d) => {
            const pct = trend.maxVal > 0 ? (d.tokens / trend.maxVal) * 100 : 0;
            return (
              <div key={d.day} className="flex-1 flex flex-col items-center gap-1">
                <span className="text-[10px] text-[#8b949e]">{d.tokens > 0 ? formatInt(d.tokens) : ''}</span>
                <div className="w-full bg-[#21262d] rounded-t relative flex-1 flex items-end">
                  <div
                    className="w-full rounded-t transition-all duration-700"
                    style={{ height: `${Math.max(4, pct)}%`, backgroundColor: '#10b981' }}
                    title={`${d.day}: ${formatInt(d.tokens)} tokens`}
                  />
                </div>
                <span className="text-[10px] text-[#6e7681] truncate w-full text-center">{d.label}</span>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

