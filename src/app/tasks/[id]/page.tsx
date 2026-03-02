'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// ========== 类型定义 ==========
interface Execution {
  id?: string;
  name?: string;
  executor?: string;
  executor_icon?: string;
  model?: string;
  status?: string;
  duration_ms?: number;
  cost_usd?: number;
  commit?: string;
  files_changed?: number;
  lines_added?: number;
  lines_removed?: number;
  started_at?: string;
  finished_at?: string;
  error?: string;
  steps?: Step[];
}

interface Step {
  name?: string;
  state?: string;
  duration_ms?: number;
}

interface VerifyReport {
  result?: string;
  summary?: string;
  content?: string;
  path?: string;
  timestamp?: string;
  verify_result?: { pass?: boolean; score?: number };
}

interface TaskDetail {
  id: string;
  title?: string;
  status?: string;
  priority?: string;
  source?: string;
  goal?: string;
  description?: string;
  proposal?: string;
  proposalContent?: string;
  created_at?: string;
  finished_at?: string;
  executionDetails?: Execution[];
  executions?: Execution[];
  verifyReports?: VerifyReport[];
  verify_result?: { pass?: boolean; score?: number };
}

// ========== 工具函数 ==========
function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  if (m < 60) return `${m}m${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}

function formatTime(iso: string | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
  } catch {
    return iso;
  }
}

function statusBadge(s: string | undefined): { text: string; cls: string } {
  switch (s) {
    case 'executing':
    case 'active': return { text: '🔄 进行中', cls: 'bg-blue-500/15 text-blue-400 border-blue-500/30' };
    case 'done':
    case 'completed': return { text: '✅ 已完成', cls: 'bg-green-500/15 text-green-400 border-green-500/30' };
    case 'registered': return { text: '📋 待执行', cls: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
    case 'proposed': return { text: '📝 已提案', cls: 'bg-purple-500/15 text-purple-400 border-purple-500/30' };
    case 'pending_approval': return { text: '⏳ 待审批', cls: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' };
    case 'blocked': return { text: '🚫 已阻塞', cls: 'bg-orange-500/15 text-orange-400 border-orange-500/30' };
    case 'cancelled': return { text: '❌ 已取消', cls: 'bg-red-500/15 text-red-400 border-red-500/30' };
    case 'verifying': return { text: '🔍 验收中', cls: 'bg-blue-500/15 text-blue-400 border-blue-500/30' };
    default: return { text: s || '未知', cls: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
  }
}

function execStatusIcon(s: string | undefined): string {
  switch (s) {
    case 'success':
    case 'completed': return '✅';
    case 'failed': return '❌';
    case 'running': return '⏳';
    case 'skipped': return '⏭️';
    default: return '⏸️';
  }
}

// ========== 组件 ==========
function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  if (!value || value === '—') return null;
  return (
    <div className="flex gap-3 py-2 border-b border-[#21262d]">
      <span className="text-[#8b949e] w-24 shrink-0 text-sm">{label}</span>
      <span className="text-[#e6edf3] text-sm">{value}</span>
    </div>
  );
}

function ExecutionCard({ exec, index }: { exec: Execution; index: number }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 mb-3">
      <div className="flex items-center justify-between cursor-pointer" onClick={() => setExpanded(!expanded)}>
        <div className="flex items-center gap-2">
          <span className="text-lg">{exec.executor_icon || '⚙️'}</span>
          <span className="text-[#e6edf3] font-medium text-sm">{exec.name || `执行 #${index + 1}`}</span>
          <span className="text-xs px-2 py-0.5 rounded border bg-[#21262d] border-[#30363d] text-[#8b949e]">
            {exec.executor || '—'}
          </span>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span>{execStatusIcon(exec.status)} {exec.status || '—'}</span>
          <span className="text-[#8b949e]">{formatDuration(exec.duration_ms)}</span>
          {exec.cost_usd != null && <span className="text-[#8b949e]">${exec.cost_usd.toFixed(2)}</span>}
          <span className="text-[#8b949e]">{expanded ? '▲' : '▼'}</span>
        </div>
      </div>

      {expanded && (
        <div className="mt-3 pt-3 border-t border-[#21262d]">
          <div className="grid grid-cols-2 gap-2 text-xs text-[#8b949e] mb-3">
            {exec.model && <div>模型: <span className="text-[#e6edf3]">{exec.model}</span></div>}
            {exec.commit && <div>Commit: <code className="text-[#e6edf3]">{exec.commit.slice(0, 8)}</code></div>}
            {exec.files_changed != null && <div>修改文件: <span className="text-[#e6edf3]">{exec.files_changed}</span></div>}
            {exec.lines_added != null && (
              <div>
                <span className="text-green-400">+{exec.lines_added}</span>
                {exec.lines_removed != null && <span className="text-red-400 ml-1">-{exec.lines_removed}</span>}
              </div>
            )}
            {exec.started_at && <div>开始: <span className="text-[#e6edf3]">{formatTime(exec.started_at)}</span></div>}
            {exec.finished_at && <div>结束: <span className="text-[#e6edf3]">{formatTime(exec.finished_at)}</span></div>}
          </div>

          {exec.error && (
            <div className="bg-red-500/10 border border-red-500/30 rounded p-2 mb-2 text-xs text-red-400">
              {exec.error}
            </div>
          )}

          {exec.steps && exec.steps.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs text-[#8b949e] mb-1">步骤:</div>
              {exec.steps.map((step, i) => (
                <div key={i} className="flex items-center gap-2 text-xs pl-2">
                  <span>{step.state === 'completed' ? '✅' : step.state === 'failed' ? '❌' : '⏸️'}</span>
                  <span className="text-[#e6edf3]">{step.name}</span>
                  {step.duration_ms != null && <span className="text-[#8b949e]">{formatDuration(step.duration_ms)}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function VerifySection({ reports, result }: { reports?: VerifyReport[]; result?: { pass?: boolean; score?: number } }) {
  if (!reports || reports.length === 0) {
    return <div className="text-[#8b949e] text-sm">暂无验收报告</div>;
  }

  return (
    <div className="space-y-3">
      {result && (
        <div className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm font-medium ${result.pass ? 'bg-green-500/15 text-green-400' : 'bg-red-500/15 text-red-400'}`}>
          {result.pass ? '✅ 验收通过' : '❌ 验收未通过'}
          {result.score != null && <span className="text-[#8b949e]">(得分: {result.score})</span>}
        </div>
      )}
      {reports.map((r, i) => (
        <div key={i} className="bg-[#161b22] border border-[#30363d] rounded-lg p-4">
          <div className="flex items-center gap-2 mb-2">
            <span>{r.result === 'PASS' ? '✅' : r.result === 'FAIL' ? '❌' : '📋'}</span>
            <span className="text-sm text-[#e6edf3] font-medium">{r.result || '验收报告'}</span>
            {r.timestamp && <span className="text-xs text-[#8b949e]">{formatTime(r.timestamp)}</span>}
          </div>
          {(r.summary || r.content) && (
            <div className="prose prose-invert prose-sm max-w-none text-xs">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{r.summary || r.content || ''}</ReactMarkdown>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ========== 主页面 ==========
export default function TaskDetailPage() {
  const params = useParams();
  const router = useRouter();
  const taskId = params?.id as string;

  const [task, setTask] = useState<TaskDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!taskId) return;

    fetch(`/dash/api/tasks/${taskId}`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (data.error) {
          setError(data.error === 'task_not_found' ? `任务 ${taskId} 不存在` : data.error);
        } else {
          setTask(data);
        }
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [taskId]);

  if (loading) {
    return (
      <main className="flex-1 p-6">
        <div className="animate-pulse text-[#8b949e]">加载中...</div>
      </main>
    );
  }

  if (error || !task) {
    return (
      <main className="flex-1 p-6">
        <button onClick={() => router.push('/dash/tasks/')} className="text-blue-400 hover:underline text-sm mb-4 inline-block">
          ← 返回任务列表
        </button>
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-6 text-red-400">
          {error || '任务不存在'}
        </div>
      </main>
    );
  }

  const badge = statusBadge(task.status);
  const executions = task.executionDetails || task.executions || [];

  return (
    <main className="flex-1 p-6 overflow-y-auto">
      {/* 导航 */}
      <button onClick={() => router.push('/dash/tasks/')} className="text-blue-400 hover:underline text-sm mb-4 inline-block">
        ← 返回任务列表
      </button>

      {/* 标题 + 状态 */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-[#e6edf3] mb-2">{task.title || task.id}</h1>
          <div className="flex items-center gap-3">
            <span className={`px-2 py-0.5 rounded-full text-xs border ${badge.cls}`}>{badge.text}</span>
            {task.priority && <span className="text-xs text-[#8b949e]">优先级: {task.priority}</span>}
            {task.source && <span className="text-xs text-[#8b949e]">来源: {task.source}</span>}
          </div>
        </div>
        <code className="text-xs text-[#8b949e] bg-[#161b22] px-2 py-1 rounded">{task.id}</code>
      </div>

      {/* 基本信息 */}
      <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
        <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">📋 基本信息</h2>
        <InfoRow label="目标" value={task.goal || task.description} />
        <InfoRow label="创建时间" value={formatTime(task.created_at)} />
        <InfoRow label="完成时间" value={formatTime(task.finished_at)} />
        {task.proposal && <InfoRow label="Proposal" value={<code className="text-xs">{task.proposal}</code>} />}
      </section>

      {/* Proposal 内容 */}
      {task.proposalContent && (
        <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
          <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">📝 Proposal</h2>
          <div className="prose prose-invert prose-sm max-w-none overflow-x-auto">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{task.proposalContent}</ReactMarkdown>
          </div>
        </section>
      )}

      {/* 执行记录 */}
      <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
        <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">
          ⚡ 执行记录 <span className="text-sm text-[#8b949e] font-normal">({executions.length})</span>
        </h2>
        {executions.length === 0 ? (
          <div className="text-[#8b949e] text-sm">暂无执行记录</div>
        ) : (
          executions.map((exec, i) => <ExecutionCard key={exec.id || i} exec={exec} index={i} />)
        )}
      </section>

      {/* 验收报告 */}
      <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
        <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">🔍 验收报告</h2>
        <VerifySection reports={task.verifyReports} result={task.verify_result} />
      </section>
    </main>
  );
}
