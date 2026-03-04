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

interface PlanTodo {
  id: string;
  task: string;
  type?: string;
  files?: string[];
  dependsOn?: string[];
  status?: string;
}

interface PlanVerifyCheck {
  name: string;
  run: string;
  expect?: string;
}

interface PlanData {
  id?: string;
  name?: string;
  description?: string;
  todos?: PlanTodo[];
  verify?: { checks?: PlanVerifyCheck[] };
}

interface ProgressData {
  completedSteps?: string[];
  currentStep?: string;
  nextStep?: string;
}

interface FeishuUrls {
  proposal?: string | null;
  solution?: string | null;
  testcase?: string | null;
  verify?: string | null;
  cocoPrompt?: string | null;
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
  solutionContent?: string;
  testcaseContent?: string;
  cocoPrompt?: string;
  solution?: string;
  testcase?: string;
  coco_prompt?: string;
  workflow_phase?: string;
  workflowPhase?: string;
  created_at?: string;
  finished_at?: string;
  executionDetails?: Execution[];
  executions?: Execution[];
  verifyReports?: VerifyReport[];
  verify_result?: { pass?: boolean; score?: number };
  plan?: PlanData;
  progress?: ProgressData;
  feishuUrls?: FeishuUrls;
  vaultInfo?: Record<string, unknown>;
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
// ========== 工作流进度条 ==========
const WORKFLOW_STEPS = [
  { key: 'proposal', label: '📝 Proposal', desc: '提案' },
  { key: 'solution', label: '📐 Solution', desc: '方案' },
  { key: 'testcase', label: '🧪 Test Case', desc: '测试' },
  { key: 'executing', label: '⚙️ Execute', desc: '执行' },
  { key: 'verified', label: '🔍 Verify', desc: '验收' },
  { key: 'done', label: '📢 Notify', desc: '通知' },
];

function WorkflowBar({ phase }: { phase: string }) {
  const phaseOrder = WORKFLOW_STEPS.map(s => s.key);
  const currentIdx = phaseOrder.indexOf(phase);

  return (
    <div className="flex items-center gap-1 mb-6 overflow-x-auto pb-2">
      {WORKFLOW_STEPS.map((step, i) => {
        const isDone = i < currentIdx;
        const isCurrent = i === currentIdx;
        const isFuture = i > currentIdx;

        return (
          <div key={step.key} className="flex items-center">
            {i > 0 && (
              <div className={`w-6 h-0.5 mx-1 ${isDone ? 'bg-green-500' : isCurrent ? 'bg-blue-500' : 'bg-[#30363d]'}`} />
            )}
            <div className={`flex flex-col items-center px-2 py-1.5 rounded-lg text-xs whitespace-nowrap ${
              isCurrent ? 'bg-blue-500/20 border border-blue-500/50 text-blue-400' :
              isDone ? 'bg-green-500/15 border border-green-500/30 text-green-400' :
              'bg-[#161b22] border border-[#30363d] text-[#8b949e]'
            }`}>
              <span>{isDone ? '✅' : isCurrent ? '🔵' : '⬜'} {step.label}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function FeishuLink({ url, label }: { url?: string | null; label: string }) {
  if (!url) return <span className="text-[#484f58] text-xs">未创建</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
       className="text-blue-400 hover:underline text-xs">
      📄 {label}
    </a>
  );
}

function DocSection({ title, content, feishuUrl, feishuLabel, defaultCollapsed }: {
  title: string;
  content?: string;
  feishuUrl?: string | null;
  feishuLabel?: string;
  defaultCollapsed?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed ?? false);
  if (!content && !feishuUrl) return null;

  return (
    <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
      <div className="flex items-center justify-between mb-3 cursor-pointer" onClick={() => setCollapsed(!collapsed)}>
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold text-[#e6edf3]">{title}</h2>
          {feishuUrl && <FeishuLink url={feishuUrl} label={feishuLabel || '飞书文档'} />}
        </div>
        <span className="text-[#8b949e] text-sm">{collapsed ? '▼ 展开' : '▲ 收起'}</span>
      </div>
      {!collapsed && content && (
        <div className="prose prose-invert prose-sm max-w-none overflow-x-auto">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
        </div>
      )}
      {!collapsed && !content && feishuUrl && (
        <div className="text-[#8b949e] text-sm">本地文件不存在，请查看飞书文档</div>
      )}
    </section>
  );
}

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

    fetch(`/dash/api/tasks/${taskId}/`)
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
  const phase = task.workflowPhase || task.workflow_phase || 'created';
  const urls = task.feishuUrls || {};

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

      {/* 🔵 6步工作流进度条 */}
      <WorkflowBar phase={phase} />

      {/* 📎 相关文档链接汇总 */}
      <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-4 mb-6">
        <h2 className="text-base font-semibold text-[#e6edf3] mb-2">📎 相关文档</h2>
        <div className="flex flex-wrap gap-4">
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-[#8b949e]">Proposal:</span>
            <FeishuLink url={urls.proposal} label="查看" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-[#8b949e]">Solution:</span>
            <FeishuLink url={urls.solution} label="查看" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-[#8b949e]">Test Case:</span>
            <FeishuLink url={urls.testcase} label="查看" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-[#8b949e]">验收报告:</span>
            <FeishuLink url={urls.verify} label="查看" />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-[#8b949e]">Coco Prompt:</span>
            <FeishuLink url={urls.cocoPrompt} label="查看" />
          </div>
        </div>
      </section>

      {/* 基本信息 */}
      <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
        <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">📋 基本信息</h2>
        <InfoRow label="目标" value={task.goal || task.description} />
        <InfoRow label="创建时间" value={formatTime(task.created_at)} />
        <InfoRow label="完成时间" value={formatTime(task.finished_at)} />
        <InfoRow label="工作流阶段" value={phase} />
        {task.proposal && <InfoRow label="Proposal" value={<code className="text-xs">{task.proposal}</code>} />}
        {task.solution && <InfoRow label="Solution" value={<code className="text-xs">{task.solution as string}</code>} />}
        {task.testcase && <InfoRow label="Test Case" value={<code className="text-xs">{task.testcase as string}</code>} />}
      </section>

      {/* Proposal 内容 */}
      <DocSection
        title="📝 Proposal"
        content={task.proposalContent}
        feishuUrl={urls.proposal}
        feishuLabel="Proposal 飞书文档"
      />

      {/* Solution 内容 */}
      <DocSection
        title="📐 Solution（解决方案）"
        content={task.solutionContent}
        feishuUrl={urls.solution}
        feishuLabel="Solution 飞书文档"
      />

      {/* Test Case 内容 */}
      <DocSection
        title="🧪 Test Case（测试用例）"
        content={task.testcaseContent}
        feishuUrl={urls.testcase}
        feishuLabel="Test Case 飞书文档"
      />

      {/* Coco Prompt */}
      <DocSection
        title="🤖 Coco Prompt"
        content={task.cocoPrompt}
        feishuUrl={urls.cocoPrompt}
        feishuLabel="Prompt 飞书文档"
        defaultCollapsed={true}
      />

      {/* 执行计划 (Plan) */}
      {task.plan?.todos && task.plan.todos.length > 0 && (
        <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
          <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">
            📐 执行计划 <span className="text-sm text-[#8b949e] font-normal">({task.plan.todos.length} 个子任务)</span>
          </h2>
          {task.plan.description && (
            <p className="text-sm text-[#8b949e] mb-3">{task.plan.description}</p>
          )}
          <div className="space-y-2">
            {task.plan.todos.map((todo, i) => (
              <div key={todo.id || i} className="bg-[#161b22] border border-[#30363d] rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[#21262d] border border-[#30363d] text-[#8b949e]">{todo.id}</span>
                  <span className="text-sm text-[#e6edf3]">{todo.task}</span>
                  {todo.type && (
                    <span className={`text-xs px-1.5 py-0.5 rounded border ${
                      todo.type === 'feature' ? 'bg-green-500/15 text-green-400 border-green-500/30' :
                      todo.type === 'bugfix' ? 'bg-red-500/15 text-red-400 border-red-500/30' :
                      'bg-gray-500/15 text-gray-400 border-gray-500/30'
                    }`}>{todo.type}</span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-xs text-[#8b949e] mt-1">
                  {todo.files && todo.files.length > 0 && (
                    <span>📁 {todo.files.join(', ')}</span>
                  )}
                  {todo.dependsOn && todo.dependsOn.length > 0 && (
                    <span>🔗 依赖: {todo.dependsOn.join(', ')}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
          {task.progress && (
            <div className="mt-3 pt-3 border-t border-[#21262d] text-xs text-[#8b949e]">
              当前步骤: <span className="text-[#e6edf3]">{task.progress.currentStep || '—'}</span>
              {task.progress.nextStep && <> → 下一步: <span className="text-[#e6edf3]">{task.progress.nextStep}</span></>}
            </div>
          )}
        </section>
      )}

      {/* 测试方案 (Verify Checklist) */}
      {task.plan?.verify?.checks && task.plan.verify.checks.length > 0 && (
        <section className="bg-[#0d1117] border border-[#30363d] rounded-lg p-5 mb-6">
          <h2 className="text-lg font-semibold text-[#e6edf3] mb-3">
            🧪 测试方案 <span className="text-sm text-[#8b949e] font-normal">({task.plan.verify.checks.length} 项检查)</span>
          </h2>
          <div className="space-y-2">
            {task.plan.verify.checks.map((check, i) => (
              <div key={i} className="bg-[#161b22] border border-[#30363d] rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm text-[#e6edf3]">#{i + 1} {check.name}</span>
                </div>
                <div className="text-xs mt-1">
                  <code className="bg-[#21262d] px-2 py-0.5 rounded text-[#8b949e] block mt-1">$ {check.run}</code>
                  {check.expect && (
                    <div className="text-[#8b949e] mt-1">期望: <span className="text-green-400">{check.expect}</span></div>
                  )}
                </div>
              </div>
            ))}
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
