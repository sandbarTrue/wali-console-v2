'use client';

import { useState, useEffect, useRef } from 'react';
import Card from '@/components/Card';
import StatusDot from '@/components/StatusDot';
import DataSourceBadge from '@/components/DataSourceBadge';
import AgentStatus from '@/components/AgentStatus';
import ModelRanking from '@/components/ModelRanking';
import CostOverview from '@/components/CostOverview';
import { ModelInfo, BrainStatus } from '@/types';
import ActiveTasksCard from '@/components/ActiveTasksCard';
import { useConsole, useAgentState } from '@/lib/console-provider';

function formatTokens(n: number): string {
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
  return n.toString();
}

function formatCost(n: number): string {
  if (n >= 1000) return '$' + (n / 1000).toFixed(1) + 'K';
  if (n >= 1) return '$' + n.toFixed(2);
  if (n > 0) return '$' + n.toFixed(4);
  return '$0';
}

// Vendor groups for homepage model cards
interface HomeVendorGroup {
  id: string;
  name: string;
  color: string;
  labelColor: string;
  modelKeys: string[];
  note?: string;
}

const HOME_VENDOR_GROUPS: HomeVendorGroup[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    color: '#a855f7',
    labelColor: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
    modelKeys: [
      'anthropic-oauth-proxy/claude-opus-4-6',
      'anthropic/claude-opus-4-6',
      'anthropic/claude-sonnet-4-5-20250929-thinking',
      'anthropic/claude-opus-4-5',
    ],
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    color: '#f59e0b',
    labelColor: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
    modelKeys: ['claude-code/aggregated', 'claude-code/glm-5', 'claude-code/claude-haiku-4-5-20251001'],
    note: '独立进程',
  },
  {
    id: 'zhipu',
    name: '智谱 AI',
    color: '#22c55e',
    labelColor: 'bg-green-500/15 text-green-400 border-green-500/30',
    modelKeys: ['zhipu/glm-4.7', 'zhipu/glm-5'],
  },
  {
    id: 'bytedance',
    name: '字节代理',
    color: '#10b981',
    labelColor: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    modelKeys: [
      'ai-agent-proxy-responses/gpt-5.2-2025-12-11',
      'ai-agent-proxy-responses/gpt-5.2-codex-2026-01-14',
      'ai-agent-proxy-google/gemini-3-pro-preview-new',
    ],
    note: '内部免费',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    color: '#06b6d4',
    labelColor: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
    modelKeys: ['coco-proxy/coco'],
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    color: '#6366f1',
    labelColor: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
    modelKeys: ['openclaw/delivery-mirror'],
    note: '系统内部',
  },
];

export default function Dashboard() {
  const { connected, command } = useConsole();
  const agent = useAgentState('main');
  const [isLive, setIsLive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const [configData, setConfigData] = useState<any>(null);

  // 实时数据 state
  const [costData, setCostData] = useState<any>(null);
  const [usageData, setUsageData] = useState<any>(null);
  const [modelsList, setModelsList] = useState<any[]>([]);

  // 从 Hub 拉取实时数据
  useEffect(() => {
    if (!connected) return;

    async function loadData() {
      try {
        const [cost, usage, modelsRes, configRes] = await Promise.all([
          command<any>('main', 'usage.cost', {}).catch(() => null),
          command<any>('main', 'usage.status', {}).catch(() => null),
          command<any>('main', 'models.list', {}).catch(() => null),
          command<any>('main', 'config.get', {}).catch(() => null),
        ]);
        if (cost) setCostData(cost);
        if (usage) setUsageData(usage);
        if (modelsRes?.models) setModelsList(modelsRes.models);
        if (configRes) setConfigData(configRes);
        setIsLive(true);
        setLoading(false);
      } catch (err) {
        console.error('Hub data load failed:', err);
        setLoading(false);
      }
    }

    loadData();
    // 每 30 秒刷新
    const timer = setInterval(loadData, 30000);
    return () => clearInterval(timer);
  }, [connected, command]);

  // Agent 状态辅助
  useEffect(() => {
    if (agent?.agent_status?.gateway_connected || agent?._meta?.online) {
      setIsLive(true);
      setLoading(false);
    }
  }, [agent]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // ========== 从 usage.cost 提取费用数据 ==========
  const todayStr = new Date().toISOString().slice(0, 10);
  const todayData = costData?.daily?.find((d: any) => d.date === todayStr);
  const totalCostToday = todayData?.totalCost || 0;
  const totalTokensToday = todayData?.totalTokens || 0;

  // 本周：最近 7 天
  const weekDays = costData?.daily?.slice(-7) || [];
  const totalCostWeek = weekDays.reduce((s: number, d: any) => s + (d.totalCost || 0), 0);
  const totalTokensWeek = weekDays.reduce((s: number, d: any) => s + (d.totalTokens || 0), 0);

  // 本月：所有 daily 数据
  const totalCostMonth = costData?.totals?.totalCost || 0;
  const totalTokensMonth = costData?.totals?.totalTokens || 0;

  // 调用次数（用 sessions 列表估算）
  const sessionCount = (agent?.sessions as any[])?.length || 0;
  const cronCount = (agent?.crons as any[])?.length || 0;

  // ========== 模型数量与大脑状态 ==========
  // 计算可用模型数量（优先从 config.models.providers，回退到 modelsList 去重）
  const availableModelCount = (() => {
    try {
      const providers = (configData as any)?.config?.models?.providers;
      const names: string[] = [];
      if (providers && typeof providers === 'object') {
        Object.values(providers).forEach((p: any) => {
          const ms = Array.isArray(p?.models) ? p.models : Object.values(p?.models || {});
          ms.forEach((m: any) => {
            const n = m?.name || m?.id || (typeof m === 'string' ? m : null);
            if (n) names.push(n);
          });
        });
      }
      if (names.length > 0) return new Set(names).size;
      const fromUsage = (modelsList || []).map((m: any) => m?.name || m?.id).filter(Boolean);
      return new Set(fromUsage).size;
    } catch {
      return (modelsList || []).length;
    }
  })();

  // 主/备模型名称（优先从 agents.defaults.model.primary，回退到模型列表前两个）
  const primaryModelRaw = (configData as any)?.config?.agents?.defaults?.model?.primary
    || (modelsList[0]?.name || modelsList[0]?.id)
    || '未配置';
  // Strip provider prefix (e.g. "anthropic-oauth-proxy/claude-opus-4-6" → "Claude Opus 4.6")
  const primaryModelId = primaryModelRaw.includes('/') ? primaryModelRaw.split('/').pop() : primaryModelRaw;
  // Try to find friendly name from config
  const primaryModel = (() => {
    try {
      const providers = (configData as any)?.config?.models?.providers;
      if (providers) {
        for (const p of Object.values(providers) as any[]) {
          const ms = Array.isArray(p?.models) ? p.models : [];
          const found = ms.find((m: any) => m.id === primaryModelId);
          if (found?.name) return found.name;
        }
      }
    } catch {}
    return primaryModelId;
  })();
  const allModelNames: string[] = (() => {
    try {
      const providers = (configData as any)?.config?.models?.providers;
      const names: string[] = [];
      if (providers && typeof providers === 'object') {
        Object.values(providers).forEach((p: any) => {
          const ms = Array.isArray(p?.models) ? p.models : Object.values(p?.models || {});
          ms.forEach((m: any) => {
            const n = m?.name || m?.id || (typeof m === 'string' ? m : null);
            if (n) names.push(n);
          });
        });
      }
      if (names.length > 0) return Array.from(new Set(names));
      const fromUsage = (modelsList || []).map((m: any) => m?.name || m?.id).filter(Boolean);
      return Array.from(new Set(fromUsage));
    } catch {
      return [];
    }
  })();
  const backupModel = (() => {
    const candidate = allModelNames.find(n => n && n !== primaryModel);
    return candidate || (allModelNames[1] || '未配置');
  })();

  const brainStatus: BrainStatus = {
    primary: primaryModel,
    backup: backupModel,
    switchCount: availableModelCount,
    lastSwitch: new Date().toISOString(),
    history: [],
  };

  // ========== 模型列表 ==========
  const topModels: ModelInfo[] = modelsList.slice(0, 8).map((m: any) => ({
    name: m.name || m.id,
    status: 'healthy' as const,
    tokensUsedToday: 0,
    tokensUsedWeek: 0,
    tokensUsedMonth: 0,
    avgResponseTime: 0,
    successRate: 100,
    color: '#6366f1',
    _apiKey: m.id,
    _calls: 0,
    _callsToday: 0,
    _callsWeek: 0,
    _callsMonth: 0,
    _inputTokens: 0,
    _outputTokens: 0,
    _cost: 0,
    _costToday: 0,
    _costWeek: 0,
    _costMonth: 0,
    _subModels: [],
  }));
  const mergedModels = topModels;

  // ========== 任务数据 ==========
  const agentTasks = (agent?.tasks as any[]) || [];
  const tasksTotal = agentTasks.length || 0;
  const tasksCompleted = agentTasks.filter((t: any) => t.status === 'done' || t.status === 'completed' || t.status === 'verified' || t.status === 'notified').length;
  const tasksActive = agentTasks.filter((t: any) => t.status === 'active' || t.status === 'executing').length;
  const businessTasks = agentTasks;
  const executions: any[] = [];

  const healthStatus = isLive ? 'healthy' : 'down';
  const healthLabel = isLive ? '正常' : '异常';
  const healthColor = isLive ? 'text-green-400' : 'text-red-400';

  // Group models by vendor for the cards section
  function getGroupModels(group: HomeVendorGroup): ModelInfo[] {
    return group.modelKeys
      .map(key => mergedModels.find(m => m._apiKey === key))
      .filter((m): m is ModelInfo => m !== null && m !== undefined && ((m._calls || 0) > 0 || m.tokensUsedMonth > 0));
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-[#8b949e] text-sm">加载数据中...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Agent Status - using new component */}
      <AgentStatus isLive={isLive} />

      {/* Active Tasks Card - 活跃任务快览 */}
      <ActiveTasksCard isLive={isLive} />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">总览仪表盘</h1>
          <p className="text-sm text-[#8b949e] mt-1">实时监控 AI Agent 运营状态</p>
        </div>
        <div className="flex items-center gap-3">
          <DataSourceBadge isLive={isLive} generatedAt={agent?._meta?.last_update ? new Date(agent._meta.last_update).toISOString() : undefined} />
          <StatusDot status={healthStatus} size="md" />
          <span className={`text-sm font-medium ${healthColor}`}>
            系统{healthLabel}
          </span>
        </div>
      </div>

      {/* Stats Overview - 4 cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <div className="text-[#8b949e] text-xs font-medium uppercase tracking-wider">今日 Tokens</div>
          <div className="text-3xl font-bold text-white mt-2">
            {formatTokens(totalTokensToday)}
          </div>
          <div className="text-xs text-[#6e7681] mt-1">
            本月 {formatTokens(totalTokensMonth)} · {sessionCount} 会话 · {cronCount} Cron
          </div>
        </Card>
        <Card>
          <div className="text-[#8b949e] text-xs font-medium uppercase tracking-wider">今日费用</div>
          <div className="text-3xl font-bold text-white mt-2">{formatCost(totalCostToday)}</div>
          <div className="text-xs text-[#6e7681] mt-1">
            本周 {formatCost(totalCostWeek)} · 本月 {formatCost(totalCostMonth)}
          </div>
        </Card>
        <Card>
          <div className="text-[#8b949e] text-xs font-medium uppercase tracking-wider">可用模型</div>
          <div className="text-3xl font-bold text-white mt-2">{availableModelCount}</div>
          <div className="flex items-center gap-1 mt-1 flex-wrap">
            {topModels.slice(0, 3).map(m => (
              <div key={m.name} className="flex items-center gap-1 mr-2">
                <StatusDot status={m.status} />
                <span className="text-[10px] text-[#8b949e]">{m.name.split(' ')[0]}</span>
              </div>
            ))}
          </div>
        </Card>
        <Card>
          <div className="text-[#8b949e] text-xs font-medium uppercase tracking-wider">任务进度</div>
          <div className="text-3xl font-bold text-white mt-2">
            {tasksTotal > 0 ? `${tasksCompleted}/${tasksTotal}` : '—'}
          </div>
          <div className="text-xs text-[#6e7681] mt-1">
            {businessTasks.find((t: any) => t.status === 'active')?.title || '无活跃任务'}
          </div>
        </Card>
      </div>

      {/* 任务进度 + 最近执行记录 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 任务进度 */}
        <Card hover={false}>
          <h2 className="text-lg font-semibold text-white mb-4">🎯 当前任务</h2>
          {(() => {
            const activeTasks = businessTasks.filter((t: any) => t.status === 'active');
            if (activeTasks.length === 0) {
              return <div className="text-center py-8 text-[#6e7681] text-sm">暂无活跃任务</div>;
            }
            return (
              <div className="space-y-3">
                {activeTasks.map((task: any, idx: number) => {
                  const execCount = (task.executions || []).length;
                  return (
                    <div key={idx} className="bg-[#161b22] rounded-lg border border-[#21262d] p-3">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium text-white">{task.title}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/15 text-green-400 border border-green-500/30">进行中</span>
                      </div>
                      {task.goal && <p className="text-[11px] text-[#6e7681] mb-2">{task.goal}</p>}
                      <div className="flex items-center gap-3 text-[10px] text-[#484f58]">
                        {task.source && <span>📎 {task.source}</span>}
                        {execCount > 0 && <span>⚡ {execCount} 次执行</span>}
                      </div>
                    </div>
                  );
                })}
                <div className="text-[10px] text-[#484f58] text-center">
                  共 {tasksTotal} 个任务 · {tasksCompleted} 已完成
                </div>
              </div>
            );
          })()}
        </Card>

        {/* 最近执行记录 */}
        <Card hover={false}>
          <h2 className="text-lg font-semibold text-white mb-4">⚡ 最近执行记录</h2>
          {executions.length > 0 ? (
            <div className="space-y-2">
              {executions.map((exec) => {
                const statusColor = exec.status === 'success' ? 'bg-green-400' :
                                   exec.status === 'failed' ? 'bg-red-400' : 'bg-yellow-400 animate-pulse';
                const durationSec = exec.duration_ms ? Math.round(exec.duration_ms / 1000) : 0;
                const durationStr = durationSec > 60 ? `${Math.floor(durationSec / 60)}分${durationSec % 60}秒` : `${durationSec}秒`;
                return (
                  <div key={exec.id} className="flex items-center gap-3 p-2 bg-[#161b22] rounded-lg border border-[#21262d]">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${statusColor}`} />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-white truncate">{exec.task_title || '—'}</div>
                      <div className="text-[10px] text-[#6e7681] mt-0.5 flex items-center gap-2">
                        <span className="text-purple-400">{exec.model}</span>
                        <span>· {durationStr}</span>
                        {exec.cost > 0 && <span className="text-cyan-400">· ${exec.cost.toFixed(2)}</span>}
                      </div>
                      {exec.status === 'failed' && exec.fail_reason && (
                        <div className="text-[10px] text-red-400 mt-0.5 truncate" title={exec.fail_reason}>
                          ❌ {exec.fail_reason}
                        </div>
                      )}
                    </div>
                    <span className={`text-[10px] px-2 py-0.5 rounded border shrink-0 ${
                      exec.status === 'success' ? 'bg-green-500/15 text-green-400 border-green-500/30' :
                      exec.status === 'failed' ? 'bg-red-500/15 text-red-400 border-red-500/30' :
                      'bg-yellow-500/15 text-yellow-400 border-yellow-500/30'
                    }`}>
                      {exec.status === 'success' ? '成功' : exec.status === 'failed' ? '失败' : '运行中'}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="text-center py-8 text-[#6e7681] text-sm">
              暂无执行记录
            </div>
          )}
        </Card>
      </div>

      {/* Brain Status */}
      <Card hover={false}>
        <h2 className="text-lg font-semibold text-white mb-4">🧠 大脑状态</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="space-y-2">
            <div className="text-xs text-[#8b949e] uppercase tracking-wider">当前主脑</div>
            <div className="flex items-center gap-2">
              <StatusDot status="healthy" size="md" />
              <span className="text-white font-medium">{brainStatus.primary}</span>
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-xs text-[#8b949e] uppercase tracking-wider">备用大脑</div>
            <div className="flex items-center gap-2">
              <StatusDot status="healthy" size="md" />
              <span className="text-white font-medium">{brainStatus.backup}</span>
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-xs text-[#8b949e] uppercase tracking-wider">
              {isLive ? '总请求数' : '切换统计'}
            </div>
            <div className="text-white">
              共 <span className="text-2xl font-bold">{brainStatus.switchCount}</span> {isLive ? '次请求' : '次'}
              
            </div>
          </div>
        </div>
      </Card>

      {/* Model Ranking - using new component */}
      {mergedModels.length > 0 && <ModelRanking models={mergedModels} title="模型用量排行" maxItems={6} />}

      {/* Cost Overview - using new component */}
      {mergedModels.length > 0 && (
        <CostOverview
          models={mergedModels}
          isLive={isLive}
          costSummary={{
            today: totalCostToday,
            week: totalCostWeek,
            month: totalCostMonth,
            tokensToday: totalTokensToday,
            tokensWeek: totalTokensWeek,
            tokensMonth: totalTokensMonth,
          }}
        />
      )}
    </div>
  );
}
