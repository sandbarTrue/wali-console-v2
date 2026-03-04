'use client';

import { useState, useEffect } from 'react';
import { useConsole, useAgentState } from '@/lib/console-provider';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// ========== Helper Functions ==========

function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m${s}s`;
}

function formatCost(n: number | null | undefined): string {
  if (!n) return '$0';
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toFixed(4)}`;
}

function statusLabel(s: string): { text: string; color: string; bg: string } {
  switch (s) {
    case 'active':
    case 'executing': return { text: '进行中', color: 'text-blue-400', bg: 'bg-blue-500/15 border-blue-500/30' };
    case 'auto_verifying': return { text: '自动验证中', color: 'text-blue-400', bg: 'bg-blue-500/15 border-blue-500/30' };
    case 'manual_verifying': return { text: '截图验证中', color: 'text-blue-400', bg: 'bg-blue-500/15 border-blue-500/30' };
    case 'registered': return { text: '待执行', color: 'text-blue-400', bg: 'bg-blue-500/15 border-blue-500/30' };
    case 'done':
    case 'completed':
    case 'verified':
    case 'notified': return { text: '已完成', color: 'text-green-400', bg: 'bg-green-500/15 border-green-500/30' };
    case 'blocked': return { text: '已阻塞', color: 'text-orange-400', bg: 'bg-orange-500/15 border-orange-500/30' };
    case 'paused': return { text: '暂停', color: 'text-yellow-400', bg: 'bg-yellow-500/15 border-yellow-500/30' };
    case 'cancelled':
    case 'terminated': return { text: '已终止', color: 'text-gray-400', bg: 'bg-gray-500/15 border-gray-500/30' };
    case 'proposed': return { text: '已提案', color: 'text-purple-400', bg: 'bg-purple-500/15 border-purple-500/30' };
    case 'pending_approval': return { text: '待审批', color: 'text-yellow-400', bg: 'bg-yellow-500/15 border-yellow-500/30' };
    case 'pending_final_review': return { text: '待最终确认', color: 'text-yellow-400', bg: 'bg-yellow-500/15 border-yellow-500/30' };
    case 'verifying': return { text: '验收中', color: 'text-blue-400', bg: 'bg-blue-500/15 border-blue-500/30' };
    case 'verify_failed': return { text: '验收失败', color: 'text-red-400', bg: 'bg-red-500/15 border-red-500/30' };
    default: return { text: s, color: 'text-[#8b949e]', bg: 'bg-[#21262d] border-[#30363d]' };
  }
}

// executor 中文名映射
function executorLabel(executor: string): string {
  const map: Record<string, string> = {
    'claude-code': 'Claude Code',
    'glm5-agent': 'GLM-5 子agent',
    'minimax-agent': 'MiniMax 子agent',
    'opus': 'Opus',
    'script': '脚本',
  };
  return map[executor] || executor;
}

function execStatusStyle(s: string): { dot: string; label: string; badge: string; icon: string } {
  switch (s) {
    case 'success':
    case 'completed':
    case 'done':
    case 'verified':
      return { dot: 'bg-green-400', label: '成功', badge: 'bg-green-500/15 text-green-400 border-green-500/30', icon: '✅' };
    case 'failed':
      return { dot: 'bg-red-400', label: '失败', badge: 'bg-red-500/15 text-red-400 border-red-500/30', icon: '❌' };
    case 'running':
      return { dot: 'bg-yellow-400 animate-pulse', label: '运行中', badge: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30', icon: '⏳' };
    case 'skipped':
      return { dot: 'bg-gray-500', label: '已跳过', badge: 'bg-gray-500/10 text-gray-500 border-gray-500/30', icon: '⏭️' };
    default:
      return { dot: 'bg-gray-400', label: '待执行', badge: 'bg-[#21262d] text-[#8b949e] border-[#30363d]', icon: '⏸️' };
  }
}

function stepStatusIcon(state: string): string {
  switch (state) {
    case 'completed': return '✅';
    case 'running': return '⏳';
    case 'failed': return '❌';
    default: return '⏸️';
  }
}

// ========== Phase helpers ==========
function phaseLabel(phase: string): { text: string; cls: string } {
  switch (phase) {
    case 'proposal': return { text: '📝 提案', cls: 'bg-purple-500/15 text-purple-400 border-purple-500/30' };
    case 'solution': return { text: '📐 方案', cls: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30' };
    case 'testcase': return { text: '🧪 测试', cls: 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30' };
    case 'executing': return { text: '⚙️ 执行', cls: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' };
    case 'executed': return { text: '⚙️ 已执行', cls: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30' };
    case 'verified': return { text: '🔍 已验收', cls: 'bg-blue-500/15 text-blue-400 border-blue-500/30' };
    case 'done': return { text: '✅ 完成', cls: 'bg-green-500/15 text-green-400 border-green-500/30' };
    case 'created': return { text: '📋 待提案', cls: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
    default: return { text: phase || '未知', cls: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
  }
}

const PHASE_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'created', label: '📋 待提案' },
  { key: 'proposal', label: '📝 提案' },
  { key: 'solution', label: '📐 方案' },
  { key: 'executing', label: '⚙️ 执行' },
  { key: 'done', label: '✅ 完成' },
];

// ========== Components ==========

// L3 步骤列表组件
function StepsList({ steps }: { steps: any[] }) {
  if (!steps || steps.length === 0) return null;

  const completed = steps.filter(s => s.state === 'completed').length;

  return (
    <div className="mt-2 space-y-1">
      <div className="text-[10px] text-[#6e7681] uppercase tracking-wider">
        步骤 {completed}/{steps.length}
      </div>
      {steps.map((step, idx) => (
        <div key={idx} className="flex items-center gap-2 text-[11px] pl-2">
          <span>{stepStatusIcon(step.state)}</span>
          <span className={step.state === 'completed' ? 'text-[#8b949e]' : 'text-white'}>
            {step.name}
          </span>
          {step.files && step.files.length > 0 && (
            <span className="text-[#484f58] truncate" title={step.files.join(', ')}>
              [{step.files[0]}{step.files.length > 1 ? ` +${step.files.length - 1}` : ''}]
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

// L2 执行记录卡片组件
function ExecutionCard({ exec, defaultOpen = false }: { exec: any; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const st = execStatusStyle(exec.status);
  const hasSteps = exec.steps && exec.steps.length > 0;
  const execName = executorLabel(exec.executor);

  return (
    <div className="group">
      <div
        onClick={() => setOpen(!open)}
        className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-[#161b22] transition-colors select-none"
      >
        {/* Executor Icon */}
        <span className="text-lg" title={execName}>{exec.executor_icon}</span>

        {/* Main Content */}
        <div className="flex-1 min-w-0">
          <div className="text-xs text-white font-medium truncate">
            {exec.name}
          </div>
          <div className="text-[10px] text-[#6e7681] mt-0.5 flex items-center gap-2 flex-wrap">
            <span className="text-purple-400">{execName}{exec.model ? ` · ${exec.model}` : ''}</span>
            {exec.duration_ms && <span>· {formatDuration(exec.duration_ms)}</span>}
            {exec.cost_usd && exec.cost_usd > 0 && <span className="text-cyan-400">· {formatCost(exec.cost_usd)}</span>}
            {exec.retry_of && <span className="text-orange-400" title={`重试自 ${exec.retry_of}`}>🔄 重试</span>}
          </div>
        </div>

        {/* Verify Result */}
        {exec.verify_result && (
          <span className={`text-[10px] px-1.5 py-0.5 rounded border ${
            exec.verify_result.passed === exec.verify_result.total
              ? 'bg-green-500/10 text-green-400 border-green-500/20'
              : 'bg-red-500/10 text-red-400 border-red-500/20'
          }`}>
            验收: {exec.verify_result.passed}/{exec.verify_result.total} {exec.verify_result.passed === exec.verify_result.total ? '✅' : '❌'}
          </span>
        )}

        {/* Status Badge */}
        <span className={`text-[10px] px-2 py-0.5 rounded border shrink-0 ${st.badge}`}>
          {st.label}
        </span>

        {/* Expand Arrow */}
        {(hasSteps || exec.prompt) && (
          <span className={`text-[#484f58] text-xs transition-transform ${open ? 'rotate-180' : ''}`}>
            ▼
          </span>
        )}
      </div>

      {/* Prompt 展示 */}
      {open && exec.prompt && (
        <div className="px-3 pb-3 pt-1 bg-[#0d1117] border-t border-[#21262d]">
          <div className="text-[10px] text-cyan-400 font-medium mb-1">📝 下发 Prompt</div>
          <pre className="text-[11px] text-[#8b949e] whitespace-pre-wrap font-mono leading-relaxed max-h-40 overflow-y-auto bg-[#161b22] rounded p-2 border border-[#21262d]">
            {exec.prompt}
          </pre>
        </div>
      )}

      {/* Expanded L3 Steps */}
      {hasSteps && open && (
        <div className="px-3 pb-3 pt-1 bg-[#0d1117] border-t border-[#21262d]">
          <StepsList steps={exec.steps} />
        </div>
      )}

      {/* Error Info */}
      {exec.status === 'failed' && exec.error && (
        <div className="px-3 pb-3 pt-1 bg-red-500/5 border-t border-red-500/20">
          <div className="text-[10px] text-red-400 font-medium mb-1">错误信息</div>
          <p className="text-[11px] text-red-400">{exec.error}</p>
        </div>
      )}
    </div>
  );
}

// L1 任务卡片组件
function TaskCard({
  task,
  isSelected,
  onClick
}: {
  task: any;
  isSelected: boolean;
  onClick: () => void;
}) {
  const st = statusLabel(task.status);
  const execDetails = task.executionDetails || [];
  const activeExecs = (execDetails as any[]).filter((e: any) => e.status !== 'skipped');
  const totalExecs = activeExecs.length;
  const successExecs = activeExecs.filter((e: any) => e.status === 'success').length;
  const failedExecs = activeExecs.filter((e: any) => e.status === 'failed').length;
  const skippedExecs = (execDetails as any[]).filter((e: any) => e.status === 'skipped').length;
  const totalSteps = (execDetails as any[]).reduce((sum: number, e: any) => sum + (e.steps?.length || 0), 0);
  const completedSteps = (execDetails as any[]).reduce((sum: number, e: any) => sum + (e.steps?.filter((s: any) => s.state === 'completed')?.length || 0), 0);

  return (
    <div
      onClick={onClick}
      className={`p-3 rounded-lg border cursor-pointer transition-all ${
        isSelected
          ? 'bg-[#161b22] border-purple-500/50 ring-1 ring-purple-500/20'
          : 'bg-[#0d1117] border-[#21262d] hover:border-[#30363d]'
      }`}
    >
      <div className="flex items-center justify-between mb-1">
        <span className={`text-sm font-medium ${task.status === 'done' || task.status === 'notified' ? 'text-[#8b949e]' : 'text-white'}`}>
          {task.title}
        </span>
        <div className="flex items-center gap-1.5">
          {task.workflow_phase && (() => {
            const pl = phaseLabel(task.workflow_phase);
            return <span className={`text-[9px] px-1 py-0.5 rounded border ${pl.cls}`}>{pl.text}</span>;
          })()}
          <span className={`text-[10px] px-1.5 py-0.5 rounded border ${st.bg} ${st.color}`}>
            {st.text}
          </span>
        </div>
      </div>
      {task.goal && (
        <p className="text-[11px] text-[#6e7681] mt-1 line-clamp-1">{task.goal}</p>
      )}
      <div className="flex items-center gap-3 mt-2 text-[10px] text-[#484f58]">
        {task.source && <span>📎 {task.source}</span>}
        <a
          href={`/dash/tasks/${task.id}`}
          onClick={(e) => e.stopPropagation()}
          className="text-blue-400 hover:underline"
        >
          📄 详情
        </a>
        {totalExecs > 0 && (
          <span className={successExecs === totalExecs ? 'text-green-400' : failedExecs > 0 ? 'text-red-400' : 'text-yellow-400'}>
            ⚡ {totalExecs} 次执行 ({successExecs} 成功{failedExecs > 0 ? ` / ${failedExecs} 失败` : ''}{skippedExecs > 0 ? ` · ${skippedExecs} 跳过` : ''})
          </span>
        )}
        {totalSteps > 0 && (
          <span>
            📋 {completedSteps}/{totalSteps} 步骤
          </span>
        )}
      </div>
    </div>
  );
}

// 工作流进度条组件
function WorkflowProgressBar({ task }: { task: any }) {
  const execDetails = task.executionDetails || [];

  // 计算工作流阶段状态
  const hasProposal = !!task.proposal;
  const hasExecutions = execDetails.length > 0;
  const allSuccess = hasExecutions && (execDetails as any[]).every((e: any) => e.status === 'success');
  const isDone = task.status === 'done' || task.status === 'notified' || task.status === 'verified';

  // PENDING_APPROVAL: 提案已完成，待确认中（应该是黄色进行中）
  const isPendingApproval = task.status === 'pending_approval';
  // PENDING_FINAL: 验收待确认
  const isPendingFinal = task.status === 'pending_final';
  // 有执行记录说明已通过审批进入执行阶段
  const hasExecuted = hasExecutions && allSuccess;

  // 6步工作流，基于 workflow_phase
  const phase = task.workflow_phase || 'created';
  const phaseOrder = ['created', 'proposal', 'solution', 'testcase', 'executing', 'verified', 'done'];
  const phaseIdx = phaseOrder.indexOf(phase === 'executed' ? 'verified' : phase);

  const stageConfig = [
    { key: 'proposal', label: '提案', icon: '📝' },
    { key: 'solution', label: '方案', icon: '📐' },
    { key: 'testcase', label: '测试', icon: '🧪' },
    { key: 'executing', label: '执行', icon: '⚙️' },
    { key: 'verified', label: '验收', icon: '🔍' },
    { key: 'done', label: '通知', icon: '📢' },
  ].map((s, i) => ({
    ...s,
    done: i < phaseIdx,
    inProgress: i === phaseIdx,
  }));

  const getStyle = (done: boolean, inProgress: boolean) => {
    if (done) return { bg: 'bg-green-500', border: 'border-green-500', text: 'text-green-400' };
    if (inProgress) return { bg: 'bg-yellow-500', border: 'border-yellow-500', text: 'text-yellow-400' };
    return { bg: 'bg-gray-600', border: 'border-gray-600', text: 'text-gray-500' };
  };

  return (
    <div className="flex items-center justify-between py-3">
      {stageConfig.map((stage, idx) => {
        const style = getStyle(stage.done, stage.inProgress || false);
        return (
          <div key={stage.key} className="flex items-center flex-1">
            <div className="flex flex-col items-center">
              <div className={`w-8 h-8 rounded-full ${style.bg} flex items-center justify-center text-white text-sm`}>
                {stage.done ? '✅' : stage.icon}
              </div>
              <span className={`text-xs mt-1 ${style.text}`}>{stage.label}</span>
            </div>
            {idx < stageConfig.length - 1 && (
              <div className={`flex-1 h-0.5 mx-2 ${stage.done ? 'bg-green-500' : 'bg-gray-700'}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

// 提案摘要卡片组件
function ProposalCard({ proposal, content }: { proposal?: string; content?: string }) {
  const [expanded, setExpanded] = useState(false);
  
  // 优先用 proposalContent（文件内容），否则用 proposal（文件路径或文本）
  const displayContent = content || proposal || '';
  const lines = displayContent.split('\n');
  const preview = lines.slice(0, 4).join('\n');
  const needsExpand = lines.length > 4 || displayContent.length > 200;

  return (
    <div className="bg-[#161b22] rounded-lg border border-cyan-500/20 overflow-hidden">
      <div className="px-3 py-2 border-b border-[#21262d] flex items-center justify-between">
        <span className="text-xs text-cyan-400 font-medium">📄 提案摘要</span>
        {needsExpand && (
          <button
            onClick={() => setExpanded(!expanded)}
            className="text-[10px] text-purple-400 hover:text-purple-300 transition-colors"
          >
            {expanded ? '收起 ▲' : '展开 ▼'}
          </button>
        )}
      </div>
      <div className="p-3 prose prose-invert prose-xs max-w-none
        [&_h1]:text-sm [&_h1]:text-white [&_h1]:mt-2 [&_h1]:mb-1
        [&_h2]:text-xs [&_h2]:text-cyan-400 [&_h2]:mt-2 [&_h2]:mb-1
        [&_h3]:text-xs [&_h3]:text-[#8b949e] [&_h3]:mt-1 [&_h3]:mb-0.5
        [&_p]:text-[11px] [&_p]:text-[#8b949e] [&_p]:my-1 [&_p]:leading-relaxed
        [&_ul]:text-[11px] [&_ul]:text-[#8b949e] [&_ul]:my-1 [&_ul]:pl-4
        [&_ol]:text-[11px] [&_ol]:text-[#8b949e] [&_ol]:my-1 [&_ol]:pl-4
        [&_li]:text-[11px] [&_li]:my-0.5
        [&_code]:text-[10px] [&_code]:bg-[#21262d] [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded
        [&_pre]:text-[10px] [&_pre]:bg-[#0d1117] [&_pre]:p-2 [&_pre]:rounded [&_pre]:border [&_pre]:border-[#21262d]
        [&_strong]:text-white
        [&_table]:text-[10px] [&_table]:w-full
        [&_th]:text-left [&_th]:text-[#8b949e] [&_th]:border-b [&_th]:border-[#21262d] [&_th]:px-2 [&_th]:py-1
        [&_td]:text-[#8b949e] [&_td]:border-b [&_td]:border-[#21262d] [&_td]:px-2 [&_td]:py-1
        [&_hr]:border-[#21262d] [&_hr]:my-2
        [&_blockquote]:border-l-2 [&_blockquote]:border-[#30363d] [&_blockquote]:pl-3 [&_blockquote]:text-[#6e7681]
        ">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children, ...props }) => (
              <a href={href} target="_blank" rel="noreferrer" {...props}>
                {children}
              </a>
            ),
            input: ({ type, checked, ...props }) => {
              if (type === 'checkbox') {
                return (
                  <span className={checked ? 'text-green-400' : 'text-[#6e7681]'}>
                    {checked ? '✅' : '⬜'}
                  </span>
                );
              }
              return <input type={type} {...props} />;
            },
          }}
        >
          {expanded ? displayContent : preview}
        </ReactMarkdown>
      </div>
    </div>
  );
}

// 审批按钮组件（proposal 确认）
function ApprovalButtons({ taskId }: { taskId: string }) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const handleApprove = async () => {
    setLoading(true);
    try {
      const res = await fetch('/dash/api/tasks/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: taskId })
      });
      const data = await res.json();
      setResult(data.status === 'proposal-approved' ? '✅ 已批准，开始执行' : '❌ ' + (data.error || '失败'));
    } catch (e: unknown) {
      setResult('❌ 网络错误: ' + (e instanceof Error ? e.message : String(e)));
    }
    setLoading(false);
  };

  const handleReject = async () => {
    const reason = prompt('拒绝原因（可选）:');
    setLoading(true);
    try {
      const res = await fetch('/dash/api/tasks/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: taskId, reason: reason || '' })
      });
      const data = await res.json();
      setResult(data.status === 'rejected' ? '🔄 已退回修改' : '❌ ' + (data.error || '失败'));
    } catch (e: unknown) {
      setResult('❌ 网络错误: ' + (e instanceof Error ? e.message : String(e)));
    }
    setLoading(false);
  };

  if (result) {
    return (
      <div className="bg-[#161b22] rounded-lg border border-[#30363d] p-3 text-center text-sm text-[#8b949e]">
        {result}
      </div>
    );
  }

  return (
    <div className="bg-[#161b22] rounded-lg border border-yellow-500/30 p-4">
      <div className="text-sm text-yellow-400 font-medium mb-3">⏳ 提案待确认</div>
      <div className="flex gap-3">
        <button
          onClick={handleApprove}
          disabled={loading}
          className="flex-1 px-4 py-2.5 bg-green-600 text-white rounded-lg hover:bg-green-500 transition-colors font-medium text-sm disabled:opacity-50"
        >
          {loading ? '处理中...' : '✅ 确认开干'}
        </button>
        <button
          onClick={handleReject}
          disabled={loading}
          className="px-4 py-2.5 bg-red-600/20 text-red-400 rounded-lg hover:bg-red-600/30 border border-red-600/30 transition-colors text-sm disabled:opacity-50"
        >
          ❌ 拒绝
        </button>
      </div>
    </div>
  );
}

// 最终确认按钮组件
function FinalApprovalButtons({ taskId }: { taskId: string }) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const handleFinalApprove = async () => {
    setLoading(true);
    try {
      const res = await fetch('/dash/api/tasks/approve-final', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: taskId })
      });
      const data = await res.json();
      setResult(data.status === 'final-approved' ? '🎉 任务完成！' : '❌ ' + (data.error || '失败'));
    } catch (e: unknown) {
      setResult('❌ 网络错误: ' + (e instanceof Error ? e.message : String(e)));
    }
    setLoading(false);
  };

  if (result) {
    return (
      <div className="bg-[#161b22] rounded-lg border border-[#30363d] p-3 text-center text-sm text-[#8b949e]">
        {result}
      </div>
    );
  }

  return (
    <div className="bg-[#161b22] rounded-lg border border-green-500/30 p-4">
      <div className="text-sm text-green-400 font-medium mb-3">📋 验收确认</div>
      <div className="flex gap-3">
        <button
          onClick={handleFinalApprove}
          disabled={loading}
          className="flex-1 px-4 py-2.5 bg-green-600 text-white rounded-lg hover:bg-green-500 transition-colors font-medium text-sm disabled:opacity-50"
        >
          {loading ? '处理中...' : '🎉 确认通过'}
        </button>
        <button
          disabled={loading}
          className="px-4 py-2.5 bg-orange-600/20 text-orange-400 rounded-lg hover:bg-orange-600/30 border border-orange-600/30 transition-colors text-sm disabled:opacity-50"
          onClick={() => { /* TODO: reject final */ }}
        >
          🔄 需要返工
        </button>
      </div>
    </div>
  );
}

// executor 中文名映射扩展
function executorLabelExtended(executor: string): string {
  const map: Record<string, string> = {
    'claude-code': 'Claude Code',
    'glm5-agent': 'GLM-5 子agent',
    'minimax-agent': 'MiniMax 子agent',
    'opus': 'Kola (Opus)',
    'coco': 'Coco (GPT-5)',
    'wake-ceo': 'Kola 手动',
    'spawn': '子Agent',
    'script': '脚本',
    'openspec': 'OpenSpec',
  };
  return map[executor] || executor;
}

// 分派优先级卡片
function DispatchPriorityCard() {
  return (
    <div className="bg-[#0d1117] rounded-lg border border-[#21262d] p-3 mt-4">
      <div className="text-xs text-[#8b949e] font-medium mb-2">🔀 分派优先级</div>
      <div className="space-y-1 text-[11px]">
        <div className="flex items-center gap-2">
          <span className="text-green-400 font-mono">1.</span>
          <span className="text-white">Claude Code + GLM-5</span>
          <span className="text-[#6e7681]">(编码)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-yellow-400 font-mono">2.</span>
          <span className="text-white">GLM-5 子agent</span>
          <span className="text-[#6e7681]">(文本)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-orange-400 font-mono">3.</span>
          <span className="text-white">MiniMax-M2.5 子agent</span>
          <span className="text-[#6e7681]">(备选)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-red-400 font-mono">4.</span>
          <span className="text-white">Opus 4.6</span>
          <span className="text-[#6e7681]">(兜底，需报备)</span>
        </div>
      </div>
    </div>
  );
}

// 验收报告卡片组件
function VerifyReportsCard({ reports }: { reports: any[] }) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  if (!reports || reports.length === 0) return null;

  const formatDate = (isoStr: string) => {
    try {
      const d = new Date(isoStr);
      return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return isoStr;
    }
  };

  const getResultStyle = (result: string) => {
    switch (result) {
      case 'PASS': case 'pass': return { icon: '✅', text: '通过', color: 'text-green-400', bg: 'bg-green-500/10 border-green-500/20' };
      case 'FAIL': case 'fail': return { icon: '❌', text: '失败', color: 'text-red-400', bg: 'bg-red-500/10 border-red-500/20' };
      default: return { icon: '❓', text: '未知', color: 'text-gray-400', bg: 'bg-gray-500/10 border-gray-500/20' };
    }
  };

  return (
    <div className="bg-[#0d1117] rounded-xl border border-[#30363d] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#21262d] flex items-center gap-2">
        <span>📋</span>
        <span className="font-semibold text-white text-sm">验收报告</span>
        <span className="text-xs text-[#6e7681]">({reports.length})</span>
      </div>
      <div className="divide-y divide-[#21262d]">
        {reports.map((report, idx) => {
          const style = getResultStyle(report.result);
          const isExpanded = expandedIndex === idx;

          return (
            <div key={idx} className="px-4 py-3">
              <div
                className="flex items-center justify-between cursor-pointer"
                onClick={() => setExpandedIndex(isExpanded ? null : idx)}
              >
                <div className="flex items-center gap-3">
                  <span className={`text-sm px-1.5 py-0.5 rounded border ${style.bg} ${style.color}`}>
                    {style.icon} {style.text}
                  </span>
                  <span className="text-xs text-[#8b949e]">{formatDate(report.created_at || report.timestamp)}</span>
                  {report.verify_result && (
                    <span className="text-[10px] text-[#6e7681]">
                      {report.verify_result.passed}/{report.verify_result.total} 检查项
                    </span>
                  )}
                </div>
                <span className="text-[#484f58] text-xs">{isExpanded ? '▲ 收起' : '▼ 展开详情'}</span>
              </div>
              {isExpanded && (
                <div className="mt-3 p-3 bg-[#161b22] rounded-lg border border-[#21262d]">
                  <div className="text-[10px] text-[#6e7681] mb-2">
                    📁 {report.file} {report.exec_id && `· ${report.exec_id}`}
                  </div>
                  <div className="max-h-60 overflow-y-auto pr-1
                    [&_h1]:text-sm [&_h1]:text-white [&_h1]:mt-2 [&_h1]:mb-1
                    [&_h2]:text-xs [&_h2]:text-cyan-400 [&_h2]:mt-2 [&_h2]:mb-1
                    [&_h3]:text-xs [&_h3]:text-[#8b949e] [&_h3]:mt-1 [&_h3]:mb-0.5
                    [&_p]:text-[11px] [&_p]:text-[#8b949e] [&_p]:my-1 [&_p]:leading-relaxed
                    [&_ul]:text-[11px] [&_ul]:text-[#8b949e] [&_ul]:my-1 [&_ul]:pl-4
                    [&_ol]:text-[11px] [&_ol]:text-[#8b949e] [&_ol]:my-1 [&_ol]:pl-4
                    [&_li]:text-[11px] [&_li]:my-0.5
                    [&_code]:text-[10px] [&_code]:bg-[#21262d] [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-cyan-300
                    [&_pre]:text-[10px] [&_pre]:bg-[#0d1117] [&_pre]:p-2 [&_pre]:rounded [&_pre]:border [&_pre]:border-[#21262d] [&_pre]:overflow-x-auto
                    [&_strong]:text-white
                    [&_a]:text-cyan-400 [&_a]:underline [&_a:hover]:text-cyan-300
                    [&_table]:text-[10px] [&_table]:w-full [&_table]:border-collapse
                    [&_th]:text-left [&_th]:text-[#8b949e] [&_th]:border-b [&_th]:border-[#21262d] [&_th]:px-2 [&_th]:py-1
                    [&_td]:text-[#8b949e] [&_td]:border-b [&_td]:border-[#21262d] [&_td]:px-2 [&_td]:py-1
                    [&_hr]:border-[#21262d] [&_hr]:my-2
                    [&_blockquote]:border-l-2 [&_blockquote]:border-[#30363d] [&_blockquote]:pl-3 [&_blockquote]:text-[#6e7681]
                  ">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children, ...props }) => (
                          <a href={href} target="_blank" rel="noreferrer" {...props}>
                            {children}
                          </a>
                        ),
                        input: ({ type, checked, ...props }) => {
                          if (type === 'checkbox') {
                            return (
                              <span className={checked ? 'text-green-400' : 'text-[#6e7681]'}>
                                {checked ? '✅' : '⬜'}
                              </span>
                            );
                          }
                          return <input type={type} {...props} />;
                        },
                      }}
                    >
                      {report.content || ''}
                    </ReactMarkdown>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ========== Main Page ==========

export default function TasksPage() {
  const { connected } = useConsole();
  const agentState = useAgentState('main');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [phaseFilter, setPhaseFilter] = useState<string>('all');

  const tasks: any[] = (agentState?.tasks as any[]) || [];

  // Auto-select first active task
  const selectedTask = tasks.find(t => t.id === selectedTaskId) ||
                       tasks.find(t => t.status === 'active') ||
                       tasks[0];

  const execDetails = selectedTask?.executionDetails || [];

  // Stats (exclude skipped from counts)
  const activeExecDetails = (execDetails as any[]).filter((e: any) => e.status !== 'skipped');
  const totalExecs = activeExecDetails.length;
  const successExecs = activeExecDetails.filter((e: any) => e.status === 'success').length;
  const totalCost = (execDetails as any[]).reduce((sum: number, e: any) => sum + (e.cost_usd || 0), 0);
  const totalDuration = (execDetails as any[]).reduce((sum: number, e: any) => sum + (e.duration_ms || 0), 0);
  const cancelledCount = tasks.filter(t => t.status === 'cancelled' || t.status === 'terminated').length;
  const proposedCount = tasks.filter(t => t.status === 'proposed').length;
  const pendingCount = tasks.filter(t => t.status === 'pending_approval').length;

  // WebSocket 实时推送，无轮询与后台同步

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-white">📋 任务看板</h1>
        <p className="text-sm text-[#8b949e] mt-1">
          {`${tasks.filter((t: any) => t.status === 'active' || t.status === 'executing').length} 个进行中 · ${proposedCount > 0 ? `${proposedCount} 个已提案 · ` : ''}${pendingCount > 0 ? `${pendingCount} 个待审批 · ` : ''}${tasks.filter((t: any) => ['done','completed','verified','notified'].includes(t.status)).length} 个已完成${cancelledCount > 0 ? ` · ${cancelledCount} 个已终止` : ''} · 共 ${tasks.length} 个任务`}
        </p>
      </div>

      {/* 两栏布局 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">

        {/* 左栏：L1 任务列表 */}
        <div className="lg:col-span-4 space-y-2">
          {/* Phase Filter Tabs */}
          <div className="flex flex-wrap gap-1 mb-3">
            {PHASE_FILTERS.map(f => (
              <button
                key={f.key}
                onClick={() => setPhaseFilter(f.key)}
                className={`text-[10px] px-2 py-1 rounded border transition-colors ${
                  phaseFilter === f.key
                    ? 'bg-blue-500/20 border-blue-500/50 text-blue-400'
                    : 'bg-[#161b22] border-[#30363d] text-[#8b949e] hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider mb-3 font-medium">业务任务 (L1)</div>
          {(() => {
            // 任务排序：进行中 > 待审批 > 验收失败 > 已完成 > 已终止
            const statusPriority: Record<string, number> = {
              'active': 1, 'executing': 1, 'auto_verifying': 1, 'manual_verifying': 1,
              'registered': 1,
              'pending_approval': 2, 'pending_final_review': 2, 'proposed': 2,
              'verify_failed': 3,
              'done': 4, 'completed': 4, 'verified': 4, 'notified': 4,
              'cancelled': 5, 'terminated': 5,
              'blocked': 2, 'paused': 2,
            };
            const filtered = phaseFilter === 'all' ? tasks : tasks.filter(t => {
              const p = t.workflow_phase || 'created';
              if (phaseFilter === 'executing') return p === 'executing' || p === 'executed';
              if (phaseFilter === 'done') return p === 'done' || p === 'verified';
              return p === phaseFilter;
            });
            const sorted = [...filtered].sort((a, b) => {
              const pa = statusPriority[a.status] ?? 99;
              const pb = statusPriority[b.status] ?? 99;
              if (pa !== pb) return pa - pb;
              // 同优先级按 created_at 倒序
              const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
              const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
              return tb - ta;
            });
            return sorted.map(task => (
              <TaskCard
                key={task.id}
                task={task}
                isSelected={selectedTask?.id === task.id}
                onClick={() => setSelectedTaskId(task.id)}
              />
            ));
          })()}
          {tasks.length === 0 && (
            <div className="text-center py-8 text-[#6e7681] text-sm">暂无任务</div>
          )}
        </div>

        {/* 右栏：选中任务的详情 + L2 执行记录 + L3 步骤 */}
        <div className="lg:col-span-8">
          {selectedTask ? (
            <div className="space-y-4">
              {/* 任务摘要 */}
              <div className="bg-[#0d1117] rounded-xl border border-[#30363d] p-4">
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-lg font-semibold text-white">{selectedTask.title}</h2>
                  <span className={`text-xs px-2 py-0.5 rounded border ${statusLabel(selectedTask.status).bg} ${statusLabel(selectedTask.status).color}`}>
                    {statusLabel(selectedTask.status).text}
                  </span>
                </div>
                {selectedTask.goal && (
                  <p className="text-sm text-[#8b949e] mb-3">{selectedTask.goal}</p>
                )}

                {/* 工作流进度条 */}
                <div className="bg-[#161b22] rounded-lg p-3 mb-3">
                  <div className="text-[10px] text-[#6e7681] uppercase tracking-wider mb-2">工作流</div>
                  <WorkflowProgressBar task={selectedTask} />
                </div>

                {/* 汇总统计 */}
                <div className="grid grid-cols-4 gap-3">
                  <div className="bg-[#161b22] rounded-lg p-2 text-center">
                    <div className="text-lg font-bold text-white">{totalExecs}</div>
                    <div className="text-[10px] text-[#6e7681]">执行次数</div>
                  </div>
                  <div className="bg-[#161b22] rounded-lg p-2 text-center">
                    <div className="text-lg font-bold text-green-400">{successExecs}</div>
                    <div className="text-[10px] text-[#6e7681]">成功</div>
                  </div>
                  <div className="bg-[#161b22] rounded-lg p-2 text-center">
                    <div className="text-lg font-bold text-purple-400">{formatCost(totalCost)}</div>
                    <div className="text-[10px] text-[#6e7681]">总费用</div>
                  </div>
                  <div className="bg-[#161b22] rounded-lg p-2 text-center">
                    <div className="text-lg font-bold text-cyan-400">{formatDuration(totalDuration)}</div>
                    <div className="text-[10px] text-[#6e7681]">总耗时</div>
                  </div>
                </div>
              </div>

              {/* 飞书文档链接 */}
              {selectedTask.feishuUrls && (Object.values(selectedTask.feishuUrls).some(Boolean)) && (
                <div className="bg-[#0d1117] rounded-xl border border-[#30363d] p-3">
                  <div className="text-xs text-[#6e7681] uppercase tracking-wider mb-2">📎 飞书文档</div>
                  <div className="flex flex-wrap gap-3">
                    {[
                      { key: 'proposal', label: 'Proposal', icon: '📝' },
                      { key: 'solution', label: 'Solution', icon: '📐' },
                      { key: 'testcase', label: 'Test Case', icon: '🧪' },
                      { key: 'verify', label: '验收报告', icon: '🔍' },
                    ].map(({ key, label, icon }) => {
                      const url = (selectedTask.feishuUrls as Record<string, string | null>)?.[key];
                      return url ? (
                        <a key={key} href={url} target="_blank" rel="noopener noreferrer"
                          className="text-xs text-blue-400 hover:underline flex items-center gap-1">
                          {icon} {label}
                        </a>
                      ) : null;
                    })}
                  </div>
                </div>
              )}

              {/* 提案摘要卡片 */}
              {selectedTask.proposal && (
                <ProposalCard proposal={selectedTask.proposal} content={selectedTask.proposalContent} />
              )}

              {/* 审批按钮 — 通过飞书卡片审批，不需要前端按钮
              {selectedTask.status === 'pending_approval' && (
                <ApprovalButtons taskId={selectedTask.id} />
              )} */}

              {/* 最终确认按钮 — 仅在 pending_final 状态显示 */}
              {selectedTask.status === 'pending_final' && (
                <FinalApprovalButtons taskId={selectedTask.id} />
              )}

              {/* L2 执行记录列表 */}
              <div className="bg-[#0d1117] rounded-xl border border-[#30363d] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#21262d] flex items-center gap-2">
                  <span>⚡</span>
                  <span className="font-semibold text-white text-sm">执行记录 (L2)</span>
                  <span className="text-xs text-[#6e7681]">({execDetails.length})</span>
                </div>
                <div className="divide-y divide-[#21262d]">
                  {execDetails.length > 0 ? (
                    (execDetails as any[]).map((exec: any, idx: number) => (
                      <ExecutionCard key={exec.id} exec={exec} defaultOpen={idx === 0} />
                    ))
                  ) : (
                    <div className="px-4 py-8 text-center text-[#6e7681] text-sm">
                      暂无执行记录
                    </div>
                  )}
                </div>
              </div>

              {/* 验收报告 */}
              {selectedTask.verify_reports && selectedTask.verify_reports.length > 0 && (
                <VerifyReportsCard reports={selectedTask.verify_reports} />
              )}
            </div>
          ) : (
            <div className="flex items-center justify-center h-64 text-[#6e7681] text-sm">
              ← 选择一个任务查看详情
            </div>
          )}
        </div>
      </div>

      {/* 分派优先级说明 */}
      <DispatchPriorityCard />
    </div>
  );
}
