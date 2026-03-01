'use client';

import { useState, useEffect } from 'react';

interface ChecklistItem {
  id: string;
  description: string;
  type: 'auto' | 'screenshot' | 'review';
  verify_command: string;
  expected: string;
  status: 'pending' | 'pass' | 'fail';
  actual: any;
  screenshot_path?: string;
}

interface Plan {
  taskId: string;
  title: string;
  status: 'draft' | 'pending_review' | 'approved' | 'executing' | 'completed' | 'failed';
  checklist: ChecklistItem[];
}

interface ChecklistPanelProps {
  taskId: string;
}

export default function ChecklistPanel({ taskId }: ChecklistPanelProps) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedItem, setExpandedItem] = useState<string | null>(null);
  const [showScreenshotModal, setShowScreenshotModal] = useState<string | null>(null);

  useEffect(() => {
    if (!taskId) return;
    
    const fetchPlan = async () => {
      try {
        setLoading(true);
        const response = await fetch(`/api/plans/${taskId}`);
        if (!response.ok) {
          if (response.status === 404) {
            setPlan(null); // 没有plan是正常的
            return;
          }
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        setPlan(data);
      } catch (err) {
        console.error('Failed to fetch plan:', err);
        setError(err instanceof Error ? err.message : '未知错误');
      } finally {
        setLoading(false);
      }
    };

    fetchPlan();
  }, [taskId]);

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'pass': return '✅';
      case 'fail': return '❌';
      case 'pending': return '⏸️';
      default: return '❓';
    }
  };

  const getTypeLabel = (type: string) => {
    switch (type) {
      case 'auto': return { text: '自动', color: 'text-green-400', bg: 'bg-green-500/10' };
      case 'screenshot': return { text: '截图', color: 'text-blue-400', bg: 'bg-blue-500/10' };
      case 'review': return { text: '人工', color: 'text-yellow-400', bg: 'bg-yellow-500/10' };
      default: return { text: type, color: 'text-gray-400', bg: 'bg-gray-500/10' };
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'pass': return 'text-green-400';
      case 'fail': return 'text-red-400';
      case 'pending': return 'text-yellow-400';
      default: return 'text-gray-400';
    }
  };

  // 构建截图路径
  const getScreenshotPath = (item: ChecklistItem) => {
    // 如果已经有screenshot_path字段，直接使用
    if (item.screenshot_path) {
      return item.screenshot_path;
    }
    // 否则根据模式构建路径
    // verify/screenshots/task-{id}/C{xx}.png
    if (item.type === 'screenshot' && plan) {
      return `verify/screenshots/task-${plan.taskId}/${item.id}.png`;
    }
    return null;
  };

  if (loading) {
    return (
      <div className="bg-[#0d1117] rounded-xl border border-[#30363d] p-4">
        <div className="text-sm text-[#8b949e]">加载Checklist中...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-[#0d1117] rounded-xl border border-red-500/30 p-4">
        <div className="text-sm text-red-400">加载失败: {error}</div>
      </div>
    );
  }

  if (!plan) {
    return null; // 没有plan时不显示
  }

  const passedCount = plan.checklist.filter(item => item.status === 'pass').length;
  const failedCount = plan.checklist.filter(item => item.status === 'fail').length;
  const totalCount = plan.checklist.length;

  return (
    <div className="bg-[#0d1117] rounded-xl border border-[#30363d] overflow-hidden">
      <div className="px-4 py-3 border-b border-[#21262d] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span>📋</span>
          <span className="font-semibold text-white text-sm">验收 Checklist</span>
          <span className="text-xs text-[#6e7681]">({totalCount} 项)</span>
        </div>
        <div className="text-xs text-[#8b949e]">
          {passedCount}/{totalCount} 通过 {failedCount > 0 && `· ${failedCount} 失败`}
        </div>
      </div>

      <div className="divide-y divide-[#21262d]">
        {plan.checklist.map((item) => {
          const typeLabel = getTypeLabel(item.type);
          const isExpanded = expandedItem === item.id;
          const screenshotPath = getScreenshotPath(item);
          
          return (
            <div key={item.id} className="px-4 py-3">
              <div className="flex items-start gap-3">
                {/* 状态图标 */}
                <div className={`text-lg ${getStatusColor(item.status)}`}>
                  {getStatusIcon(item.status)}
                </div>
                
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm text-white">{item.description}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${typeLabel.bg} ${typeLabel.color}`}>
                      {typeLabel.text}
                    </span>
                  </div>
                  
                  {/* 验证命令（如果有） */}
                  {item.verify_command && (
                    <div className="text-[11px] text-[#6e7681] font-mono mb-1">
                      <span className="text-[#484f58]">$ </span>
                      {item.verify_command}
                    </div>
                  )}
                  
                  {/* 预期结果 */}
                  <div className="text-[11px] text-[#8b949e] mb-1">
                    <span className="text-[#6e7681]">预期: </span>
                    {item.expected}
                  </div>
                  
                  {/* 实际结果（如果有） */}
                  {item.actual && (
                    <div className="text-[11px] text-[#8b949e]">
                      <span className="text-[#6e7681]">实际: </span>
                      {typeof item.actual === 'string' ? item.actual : JSON.stringify(item.actual)}
                    </div>
                  )}
                  
                  {/* 截图缩略图 */}
                  {item.type === 'screenshot' && screenshotPath && (
                    <div className="mt-2">
                      <div className="text-[10px] text-[#6e7681] mb-1">截图预览:</div>
                      <button
                        onClick={() => setShowScreenshotModal(screenshotPath)}
                        className="relative overflow-hidden rounded border border-[#30363d] hover:border-[#484f58] transition-colors"
                      >
                        <div className="w-24 h-18 bg-[#161b22] flex items-center justify-center">
                          <span className="text-[10px] text-[#6e7681]">点击预览</span>
                        </div>
                      </button>
                    </div>
                  )}
                </div>
                
                {/* 展开按钮（如果有详细信息） */}
                {(item.verify_command || item.actual || screenshotPath) && (
                  <button
                    onClick={() => setExpandedItem(isExpanded ? null : item.id)}
                    className="text-[#484f58] hover:text-[#8b949e] text-xs transition-colors"
                  >
                    {isExpanded ? '▲ 收起' : '▼ 详情'}
                  </button>
                )}
              </div>
              
              {/* 展开的详细信息 */}
              {isExpanded && (
                <div className="mt-3 pl-9 pr-4">
                  {/* 验证命令详情 */}
                  {item.verify_command && (
                    <div className="mb-2">
                      <div className="text-[10px] text-[#6e7681] mb-1">验证命令:</div>
                      <pre className="text-[11px] text-[#8b949e] bg-[#161b22] rounded p-2 border border-[#21262d] overflow-x-auto">
                        {item.verify_command}
                      </pre>
                    </div>
                  )}
                  
                  {/* 实际结果详情 */}
                  {item.actual && (
                    <div>
                      <div className="text-[10px] text-[#6e7681] mb-1">实际结果:</div>
                      <pre className="text-[11px] text-[#8b949e] bg-[#161b22] rounded p-2 border border-[#21262d] overflow-x-auto">
                        {typeof item.actual === 'string' ? item.actual : JSON.stringify(item.actual, null, 2)}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      
      {/* 截图预览模态框 */}
      {showScreenshotModal && (
        <div 
          className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4"
          onClick={() => setShowScreenshotModal(null)}
        >
          <div 
            className="bg-[#0d1117] rounded-xl border border-[#30363d] max-w-4xl max-h-[90vh] overflow-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#21262d] flex items-center justify-between">
              <span className="text-sm text-white">截图预览</span>
              <button
                onClick={() => setShowScreenshotModal(null)}
                className="text-[#8b949e] hover:text-white text-lg"
              >
                ✕
              </button>
            </div>
            <div className="p-4">
              <div className="text-center">
                <img
                  src={`/${showScreenshotModal}`}
                  alt="截图"
                  className="max-w-full max-h-[70vh] mx-auto rounded"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                    const parent = (e.target as HTMLImageElement).parentElement;
                    if (parent) {
                      const errorDiv = document.createElement('div');
                      errorDiv.className = 'text-red-400 text-sm p-4';
                      errorDiv.textContent = '无法加载截图';
                      parent.appendChild(errorDiv);
                    }
                  }}
                />
                <div className="mt-2 text-xs text-[#6e7681]">
                  {showScreenshotModal}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}