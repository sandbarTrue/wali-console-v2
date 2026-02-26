'use client';

import { useConsole, useAgents } from '@/lib/console-provider';
import { useEffect, useState } from 'react';

function formatCost(n: number): string {
  if (n >= 1000) return '$' + (n / 1000).toFixed(1) + 'K';
  if (n >= 1) return '$' + n.toFixed(2);
  if (n > 0) return '$' + n.toFixed(4);
  return '$0';
}

function formatTokens(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return n.toString();
}

function formatTimeAgo(iso: string | number): string {
  const ts = typeof iso === 'number' ? iso : new Date(iso).getTime();
  const diff = Date.now() - ts;
  if (diff < 0) return 'just now';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m ago`;
}

function StatusBadge({ online }: { online: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium ${
      online
        ? 'bg-green-500/15 text-green-400 border border-green-500/30'
        : 'bg-red-500/15 text-red-400 border border-red-500/30'
    }`}>
      <span className={`w-2 h-2 rounded-full ${online ? 'bg-green-400 animate-pulse' : 'bg-red-400'}`} />
      {online ? 'Online' : 'Offline'}
    </span>
  );
}

function StatCard({ label, value, sub, icon }: { label: string; value: string | number; sub?: string; icon: string }) {
  return (
    <div className="bg-[#21262d] border border-[#30363d] rounded-xl p-4">
      <div className="flex items-center gap-2 text-[#8b949e] text-xs mb-2">
        <span>{icon}</span>
        <span>{label}</span>
      </div>
      <div className="text-2xl font-bold text-white">{value}</div>
      {sub && <div className="text-xs text-[#6e7681] mt-1">{sub}</div>}
    </div>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */

export default function HubPage() {
  const { connected, command } = useConsole();
  const instances = useAgents();
  const [refreshing, setRefreshing] = useState(false);

  // Aggregated data states
  const [sessionCount, setSessionCount] = useState(0);
  const [recentSessions, setRecentSessions] = useState<any[]>([]);
  const [activeCount, setActiveCount] = useState(0);

  const [totalCost, setTotalCost] = useState(0);
  const [totalTokens, setTotalTokens] = useState(0);
  const [dailyCount, setDailyCount] = useState(0);
  const [usageDaily, setUsageDaily] = useState<any[]>([]);

  const [cronJobs, setCronJobs] = useState<any[]>([]);
  const [skills, setSkills] = useState<any[]>([]);
  const [channels, setChannels] = useState<Record<string, any>>({});
  const [lastUpdate, setLastUpdate] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const loading = refreshing && !connected;
  const refresh = async () => {
    if (!connected) return;
    try {
      setRefreshing(true);
      // sessions.list
      const sres: any = await command('main', 'sessions.list', {});
      const ss: any[] = sres?.sessions || [];
      setRecentSessions(ss);
      setSessionCount(sres?.count || ss.length || 0);
      const active = ss.filter((s: any) => s.updatedAt && (Date.now() - s.updatedAt) < 30 * 60_000).length;
      setActiveCount(active);

      // usage.cost
      const ures: any = await command('main', 'usage.cost', {});
      const totals = ures?.totals || {};
      setTotalCost(totals?.totalCost || 0);
      setTotalTokens(totals?.totalTokens || 0);
      const daily = ures?.daily || [];
      setDailyCount(daily.length || 0);
      setUsageDaily(daily);

      // cron.list
      const cres: any = await command('main', 'cron.list', { includeDisabled: true });
      setCronJobs(cres?.jobs || []);

      // channels.status
      const chres: any = await command('main', 'channels.status', {});
      setChannels(chres?.channels || {});

      // skills.status
      const skres: any = await command('main', 'skills.status', {});
      setSkills(skres?.skills || []);

      setLastUpdate(Date.now());
      setError(null);
    } catch (e: any) {
      console.error('Hub refresh failed:', e);
      setError(e?.message || '加载失败');
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!connected) return;
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  if (loading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-white flex items-center gap-2">🌐 Console Hub</h1>
        <div className="flex items-center justify-center py-20 text-[#8b949e]">
          <div className="animate-spin mr-3 h-5 w-5 border-2 border-blue-400 border-t-transparent rounded-full" />
          连接中...
        </div>
      </div>
    );
  }

  // Get top models by cost from usage.daily data
  const modelCosts: Record<string, { calls: number; cost: number; tokens: number }> = {};
  if (usageDaily && usageDaily.length > 0) {
    for (const day of usageDaily) {
      if (day.models) {
        for (const [modelId, data] of Object.entries(day.models as Record<string, any>)) {
          if (!modelCosts[modelId]) modelCosts[modelId] = { calls: 0, cost: 0, tokens: 0 };
          modelCosts[modelId].calls += (data as any).calls || 0;
          modelCosts[modelId].cost += (data as any).totalCost || (data as any).cost || 0;
          modelCosts[modelId].tokens += (data as any).totalTokens || 0;
        }
      }
    }
  }
  const topModels = Object.entries(modelCosts)
    .map(([id, data]) => ({ id, ...data }))
    .filter(m => m.cost > 0)
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 10);

  // Cron jobs
  // cronJobs 已由 snap?.crons 提供

  // Skills
  const workspaceSkills = skills.filter((s: any) => s?.source === 'workspace' || (s?.filePath || '').includes('workspace/skills'));
  const bundledSkills = skills.filter((s: any) => s?.bundled || /bundled|builtin/i.test(s?.source || '') || s?.source === 'openclaw-extra');

  // Channels
  const activeChannels = Object.values(channels).filter((c: any) => c?.running).length;

  // Current instance
  const currentInstance = instances.find(i => i.id === 'wali-bytedance');

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-white flex items-center gap-2">🌐 Console Hub</h1>
        <div className="flex items-center gap-3">
          {lastUpdate && (
            <span className="text-xs text-[#6e7681]">更新于 {formatTimeAgo(lastUpdate)}</span>
          )}
          <button
            onClick={refresh}
            disabled={loading}
            className="px-3 py-1.5 text-xs bg-[#21262d] border border-[#30363d] rounded-lg text-[#8b949e] hover:text-white hover:border-[#484f58] transition-colors disabled:opacity-50"
          >
            {loading ? '⏳' : '🔄'} 刷新
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-4 text-red-400 text-sm">❌ {error}</div>
      )}

      {/* Instance Cards */}
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-[#e6edf3] flex items-center gap-2">📡 实例状态</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {instances.map((inst) => (
            <div
              key={inst.id}
              className={`bg-[#21262d] border rounded-xl p-5 transition-colors ${
                inst.online ? 'border-green-500/30' : 'border-[#30363d]'
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-xl">🤖</span>
                  <span className="text-white font-medium">{inst.name}</span>
                </div>
                <StatusBadge online={inst.online} />
              </div>
              <div className="space-y-1 text-xs text-[#8b949e]">
                <div>ID: <span className="text-[#e6edf3] font-mono">{inst.id}</span></div>
                <div>模式: <span className="text-[#e6edf3]">
                  {inst.mode}
                </span></div>
              </div>
            </div>
          ))}
          {instances.length === 0 && (
            <div className="col-span-full text-center py-8 text-[#6e7681]">暂无注册实例</div>
          )}
        </div>
      </div>

      {/* Key Metrics */}
      {connected && (
        <>
          <h2 className="text-lg font-semibold text-[#e6edf3] flex items-center gap-2">
            📊 {currentInstance?.name || 'wali-bytedance'} — 聚合数据
          </h2>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <StatCard
              icon="💬"
              label="会话总数"
              value={sessionCount}
              sub={`活跃 ${activeCount}`}
            />
            <StatCard
              icon="💰"
              label="累计花费"
              value={formatCost(totalCost)}
              sub={`${dailyCount} 天`}
            />
            <StatCard
              icon="📊"
              label="总 Tokens"
              value={formatTokens(totalTokens || 0)}
              sub={''}
            />
            <StatCard
              icon="⏰"
              label="Cron 任务"
              value={cronJobs.length}
              sub={cronJobs.length > 0 ? '✅ 运行中' : '❌ 未知'}
            />
            <StatCard
              icon="🧩"
              label="Skills"
              value={skills.length}
              sub={`${bundledSkills.length} 内置 + ${workspaceSkills.length} 工作区`}
            />
            <StatCard
              icon="📡"
              label="通道"
              value={activeChannels}
              sub={`共 ${Object.keys(channels).length} 个配置`}
            />
          </div>

          {/* Top Models by Cost */}
          {topModels.length > 0 && (
            <div className="bg-[#21262d] border border-[#30363d] rounded-xl p-5">
              <h3 className="text-sm font-semibold text-[#e6edf3] mb-4 flex items-center gap-2">
                🧠 模型用量 Top 10（{dailyCount}天累计花费）
              </h3>
              <div className="space-y-2">
                {topModels.map((m, i) => {
                  const maxCost = topModels[0]?.cost || 1;
                  const pct = (m.cost / maxCost) * 100;
                  return (
                    <div key={m.id} className="flex items-center gap-3 text-xs">
                      <span className="text-[#6e7681] w-5 text-right">{i + 1}.</span>
                      <span className="text-[#e6edf3] font-mono truncate w-64" title={m.id}>
                        {m.id}
                      </span>
                      <div className="flex-1 h-3 bg-[#161b22] rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-blue-500 to-purple-500"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-[#8b949e] w-16 text-right">{formatCost(m.cost)}</span>
                      <span className="text-[#6e7681] w-24 text-right">{m.calls.toLocaleString()} calls</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Recent Sessions */}
          {recentSessions.length > 0 && (
            <div className="bg-[#21262d] border border-[#30363d] rounded-xl p-5">
              <h3 className="text-sm font-semibold text-[#e6edf3] mb-4 flex items-center gap-2">
                💬 最近会话 ({sessionCount})
              </h3>
              <div className="space-y-2">
                {recentSessions.slice(0, 12).map((s: any) => (
                  <div key={s.key} className="flex items-center gap-3 text-xs py-1 border-b border-[#30363d] last:border-0">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                      s.kind === 'main' ? 'bg-blue-500/15 text-blue-400' :
                      s.kind === 'group' ? 'bg-green-500/15 text-green-400' :
                      s.kind === 'subagent' ? 'bg-yellow-500/15 text-yellow-400' :
                      'bg-gray-500/15 text-gray-400'
                    }`}>
                      {s.kind}
                    </span>
                    <span className="text-[#e6edf3] truncate flex-1" title={s.key}>
                      {s.displayName || s.label || s.key}
                    </span>
                    <span className="text-[#6e7681] font-mono truncate max-w-40" title={s.model}>
                      {s.model || s.modelProvider || '-'}
                    </span>
                    {s.totalTokens > 0 && (
                      <span className="text-[#6e7681]">{formatTokens(s.totalTokens)} tok</span>
                    )}
                    {s.updatedAt && (
                      <span className="text-[#6e7681]">{formatTimeAgo(s.updatedAt)}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Cron Jobs */}
          {cronJobs.length > 0 && (
            <div className="bg-[#21262d] border border-[#30363d] rounded-xl p-5">
              <h3 className="text-sm font-semibold text-[#e6edf3] mb-4 flex items-center gap-2">
                ⏰ 定时任务 ({cronJobs.length})
              </h3>
              <div className="space-y-2">
                {cronJobs.map((job: any) => (
                  <div key={job.id} className="flex items-center gap-3 text-xs py-1 border-b border-[#30363d] last:border-0">
                    <span className={`w-2 h-2 rounded-full ${job.enabled !== false ? 'bg-green-400' : 'bg-gray-500'}`} />
                    <span className="text-[#e6edf3] truncate flex-1">{job.name || job.id}</span>
                    {job.schedule?.expr && (
                      <span className="text-[#6e7681] font-mono text-[10px]">{job.schedule.expr}</span>
                    )}
                    {job.schedule?.kind === 'every' && (
                      <span className="text-[#6e7681] font-mono text-[10px]">every {Math.round((job.schedule.everyMs || 0) / 60000)}m</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Channels */}
          {Object.keys(channels).length > 0 && (
            <div className="bg-[#21262d] border border-[#30363d] rounded-xl p-5">
              <h3 className="text-sm font-semibold text-[#e6edf3] mb-4 flex items-center gap-2">
                📡 通道状态
              </h3>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                {Object.entries(channels).map(([name, data]: [string, any]) => {
                  const running = data?.running === true;
                  return (
                    <div key={name} className="flex items-center gap-2 text-xs bg-[#161b22] rounded-lg px-3 py-2">
                      <span className={`w-2 h-2 rounded-full ${running ? 'bg-green-400' : 'bg-gray-500'}`} />
                      <span className="text-[#e6edf3] font-medium">{name}</span>
                      <span className={`ml-auto text-[10px] ${running ? 'text-green-400' : 'text-gray-500'}`}>
                        {running ? 'RUNNING' : 'STOPPED'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Skills */}
          {skills.length > 0 && (
            <div className="bg-[#21262d] border border-[#30363d] rounded-xl p-5">
              <h3 className="text-sm font-semibold text-[#e6edf3] mb-4 flex items-center gap-2">
                🧩 Skills ({skills.length})
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {workspaceSkills.length > 0 && (
                  <div>
                    <div className="text-xs text-[#8b949e] mb-2">📁 工作区 Skills ({workspaceSkills.length})</div>
                    <div className="flex flex-wrap gap-1.5">
                      {workspaceSkills.map((s: any) => (
                        <span key={s.name} className="px-2 py-0.5 bg-blue-500/10 text-blue-400 border border-blue-500/20 rounded text-[10px] font-mono">
                          {s.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {bundledSkills.length > 0 && (
                  <div>
                    <div className="text-xs text-[#8b949e] mb-2">📦 内置 Skills ({bundledSkills.length})</div>
                    <div className="flex flex-wrap gap-1.5">
                      {bundledSkills.map((s: any) => (
                        <span key={s.name} className="px-2 py-0.5 bg-gray-500/10 text-gray-400 border border-gray-500/20 rounded text-[10px] font-mono">
                          {s.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
