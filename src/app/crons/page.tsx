'use client';

import { useState, useEffect } from 'react';
import Card from '@/components/Card';
import StatusDot from '@/components/StatusDot';
import { useGateway } from '@/lib/gateway-provider';

const STATS_API = 'https://junaitools.com/wali-api/stats.json';

interface CronRun {
  id: string;
  cronId: string;
  startTime: string;
  endTime?: string;
  status: 'running' | 'success' | 'failed';
  duration?: number;
  error?: string;
}

interface CronJob {
  id: string;
  name: string;
  enabled: boolean;
  schedule?: string;
  sessionTarget?: string;
  payload?: { kind: string; text?: string; message?: string };
  lastRun?: string;
  lastStatus?: string;
  lastDuration?: number;
  nextRun?: string;
  consecutiveFailures?: number;
  note?: string;
  runs?: CronRun[];
  [key: string]: unknown;
}

function formatDuration(seconds: number): string {
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function formatSchedule(job: CronJob): string {
  const sched = job.schedule as Record<string, unknown> | string | undefined;
  if (!sched) return '-';
  if (typeof sched === 'string') {
    const parts = sched.split(' ');
    if (parts.length >= 5) {
      const [min, hour, dom, mon, dow] = parts;
      if (dom === '*' && mon === '*' && dow === '*') {
        if (min.startsWith('*/')) return `每${min.slice(2)}分钟`;
        return `每天 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
      }
    }
    return sched;
  }
  // Object form: { kind: 'cron', expr: '...' } or { kind: 'every', everyMs: ... } or { kind: 'at', at: '...' }
  if (typeof sched === 'object') {
    const s = sched as Record<string, unknown>;
    if (s.kind === 'cron' && typeof s.expr === 'string') {
      const parts = (s.expr as string).split(' ');
      if (parts.length >= 5) {
        const [min, hour] = parts;
        if (min.startsWith('*/')) return `每${min.slice(2)}分钟`;
        return `每天 ${hour.padStart(2, '0')}:${min.padStart(2, '0')}`;
      }
      return s.expr as string;
    }
    if (s.kind === 'every' && typeof s.everyMs === 'number') {
      const mins = Math.round((s.everyMs as number) / 60000);
      if (mins >= 60) return `每${Math.round(mins / 60)}小时`;
      return `每${mins}分钟`;
    }
    if (s.kind === 'at' && s.at) return `一次性 @ ${new Date(s.at as string).toLocaleString('zh-CN')}`;
    return JSON.stringify(s);
  }
  return '-';
}

function getScheduleRaw(job: CronJob): string {
  const sched = job.schedule as Record<string, unknown> | string | undefined;
  if (!sched) return '-';
  if (typeof sched === 'string') return sched;
  if (typeof sched === 'object') {
    const s = sched as Record<string, unknown>;
    if (s.kind === 'cron') return s.expr as string || '-';
    if (s.kind === 'every') return `${(s.everyMs as number) / 1000}s`;
    if (s.kind === 'at') return s.at as string || '-';
  }
  return '-';
}

export default function CronsPage() {
  const { connected, request } = useGateway();
  const [crons, setCrons] = useState<CronJob[]>([]);
  const [selectedCron, setSelectedCron] = useState<CronJob | null>(null);
  const [runs, setRuns] = useState<CronRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState('');
  const [dataSource, setDataSource] = useState<'gateway' | 'http'>('http');
  const [triggering, setTriggering] = useState<string | null>(null);

  // Load crons - prefer Gateway, fallback to HTTP
  useEffect(() => {
    let cancelled = false;

    async function loadFromGateway() {
      if (!connected) return false;
      try {
        const result = await request<{ jobs: CronJob[] }>('cron.list', {});
        if (result?.jobs && !cancelled) {
          setCrons(result.jobs);
          setDataSource('gateway');
          setLoading(false);
          setError(null);
          return true;
        }
      } catch (err) {
        console.error('Gateway cron.list failed:', err);
      }
      return false;
    }

    async function loadFromHttp() {
      try {
        const res = await fetch(`${STATS_API}?t=${Date.now()}`);
        if (!res.ok) throw new Error('Failed to fetch');
        const data = await res.json();
        if (cancelled) return;
        const cronData = data.crons || [];
        const jobs = Array.isArray(cronData) ? cronData : (cronData.jobs || []);
        setCrons(jobs);
        setLastUpdate(data.generated_at || '');
        setDataSource('http');
        setError(null);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unknown error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    async function load() {
      const gatewayOk = await loadFromGateway();
      if (!gatewayOk) {
        await loadFromHttp();
      }
    }

    load();
    const interval = setInterval(load, 30000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [connected, request]);

  // Load runs for selected cron
  useEffect(() => {
    if (!selectedCron || !connected) return;

    async function loadRuns() {
      if (!selectedCron) return;
      setLoadingRuns(true);
      try {
        const result = await request<{ runs: CronRun[] }>('cron.runs', {
          cronId: selectedCron.id,
          limit: 20,
        });
        setRuns(result?.runs || []);
      } catch (err) {
        console.error('Failed to load runs:', err);
        setRuns([]);
      } finally {
        setLoadingRuns(false);
      }
    }

    loadRuns();
  }, [selectedCron, connected, request]);

  // Trigger cron manually
  const handleTrigger = async (cron: CronJob) => {
    if (!connected) return;

    setTriggering(cron.id);
    try {
      await request('cron.run', { cronId: cron.id });
      // Refresh the list
      const result = await request<{ jobs: CronJob[] }>('cron.list', {});
      if (result?.jobs) {
        setCrons(result.jobs);
      }
    } catch (err) {
      console.error('Failed to trigger cron:', err);
    } finally {
      setTriggering(null);
    }
  };

  const enabledCount = crons.filter((c) => c.enabled !== false).length;
  const failedCount = crons.filter((c) => (c.consecutiveFailures || 0) > 0).length;

  if (loading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-white">⏰ Cron 任务</h1>
        <p className="text-sm text-[#8b949e] mt-1">加载中...</p>
      </div>
    );
  }

  if (error && crons.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-white">⏰ Cron 任务</h1>
        <p className="text-sm text-red-400 mt-1">Error: {error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">⏰ Cron 任务</h1>
          <p className="text-sm text-[#8b949e] mt-1">
            共 {crons.length} 个任务 · {enabledCount} 个启用
            {failedCount > 0 && <span className="text-red-400 ml-1"> · {failedCount} 个异常</span>}
          </p>
        </div>
        <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs self-start ${
          dataSource === 'gateway'
            ? 'bg-purple-500/10 border border-purple-500/30'
            : 'bg-green-500/10 border border-green-500/30'
        }`}>
          <span className={`w-2 h-2 rounded-full animate-pulse ${
            dataSource === 'gateway' ? 'bg-purple-400' : 'bg-green-400'
          }`} />
          <span className={`font-medium ${
            dataSource === 'gateway' ? 'text-purple-400' : 'text-green-400'
          }`}>
            {dataSource === 'gateway' ? '🟣 Gateway' : '🟢 HTTP'}
          </span>
          {lastUpdate && dataSource === 'http' && (
            <span className="text-[#6e7681] ml-1">· {new Date(lastUpdate).toLocaleTimeString('zh-CN')}</span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">总任务</div>
          <div className="text-2xl font-bold text-white mt-1">{crons.length}</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">已启用</div>
          <div className="text-2xl font-bold text-green-400 mt-1">{enabledCount}</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">已禁用</div>
          <div className="text-2xl font-bold text-gray-400 mt-1">{crons.length - enabledCount}</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">异常</div>
          <div className="text-2xl font-bold text-red-400 mt-1">{failedCount}</div>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Cron List */}
        <div className="lg:col-span-2 space-y-3">
          {crons.map((cron, i) => (
            <Card
              key={cron.id || i}
              className={`${cron.enabled === false ? 'opacity-60' : ''} ${selectedCron?.id === cron.id ? 'ring-2 ring-purple-500' : ''}`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <div
                  className="flex items-center gap-3 flex-1 min-w-0 cursor-pointer"
                  onClick={() => setSelectedCron(cron)}
                >
                  <StatusDot
                    status={cron.enabled === false ? 'disabled' : (cron.consecutiveFailures || 0) > 0 ? 'failed' : 'active'}
                    size="md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-white truncate">{cron.name || cron.id || `Cron #${i + 1}`}</h3>
                      {cron.enabled === false && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-500/10 text-gray-400 border border-gray-500/30 shrink-0">已禁用</span>
                      )}
                      {(cron.consecutiveFailures || 0) > 0 && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 text-red-400 border border-red-500/30 shrink-0">
                          连续{cron.consecutiveFailures}次失败
                        </span>
                      )}
                      {cron.sessionTarget && (
                        <span className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                          cron.sessionTarget === 'isolated' ? 'bg-purple-500/10 text-purple-400 border-purple-500/30' : 'bg-blue-500/10 text-blue-400 border-blue-500/30'
                        }`}>{cron.sessionTarget}</span>
                      )}
                    </div>
                    <div className="text-xs text-[#6e7681] mt-0.5 flex items-center gap-3">
                      <span className="font-mono bg-[#21262d] px-1.5 py-0.5 rounded">{getScheduleRaw(cron)}</span>
                      <span>{formatSchedule(cron)}</span>
                    </div>
                    {cron.payload?.text && (
                      <div className="text-[10px] text-[#6e7681] mt-1 truncate max-w-md">{cron.payload.text.substring(0, 80)}...</div>
                    )}
                  </div>
                </div>
                {/* Manual trigger button */}
                {connected && cron.enabled !== false && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTrigger(cron);
                    }}
                    disabled={triggering === cron.id}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-purple-500/20 text-purple-400 hover:bg-purple-500/30 disabled:opacity-50 shrink-0"
                  >
                    {triggering === cron.id ? 'Running...' : 'Run Now'}
                  </button>
                )}
              </div>
            </Card>
          ))}
          {crons.length === 0 && (
            <div className="text-center py-10 text-[#6e7681]">暂无 Cron 任务数据</div>
          )}
        </div>

        {/* Run History Panel */}
        <div className="lg:col-span-1">
          <Card hover={false}>
            <h2 className="text-sm font-semibold text-white mb-4">
              执行记录 {selectedCron && `· ${selectedCron.name}`}
            </h2>
            {!selectedCron ? (
              <div className="text-center py-8 text-[#6e7681] text-xs">
                点击任务查看执行记录
              </div>
            ) : loadingRuns ? (
              <div className="text-center py-8 text-[#6e7681] text-xs">
                加载中...
              </div>
            ) : runs.length === 0 ? (
              <div className="text-center py-8 text-[#6e7681] text-xs">
                暂无执行记录
              </div>
            ) : (
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {runs.map(run => (
                  <div
                    key={run.id}
                    className="p-2 bg-[#0d1117] rounded-lg border border-[#21262d]"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${
                        run.status === 'success' ? 'bg-green-500/10 text-green-400 border-green-500/30' :
                        run.status === 'failed' ? 'bg-red-500/10 text-red-400 border-red-500/30' :
                        'bg-yellow-500/10 text-yellow-400 border-yellow-500/30'
                      }`}>
                        {run.status === 'running' ? '运行中' : run.status === 'success' ? '成功' : '失败'}
                      </span>
                      <span className="text-[10px] text-[#6e7681]">
                        {new Date(run.startTime).toLocaleString('zh-CN')}
                      </span>
                    </div>
                    {run.duration && (
                      <div className="text-[10px] text-[#8b949e]">
                        耗时: {formatDuration(Math.round(run.duration / 1000))}
                      </div>
                    )}
                    {run.error && (
                      <div className="text-[10px] text-red-400 mt-1 truncate" title={run.error}>
                        ❌ {run.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
