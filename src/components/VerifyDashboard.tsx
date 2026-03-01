'use client';

import { useEffect, useState } from 'react';
import ProgressBar from './ProgressBar';

interface VerifyItem {
  id: string;
  description: string;
  type: string;
  verify_command: string;
  expected: string;
  actual: string;
  status: 'pass' | 'fail' | 'skip';
}

interface VerifyReport {
  taskId: string;
  timestamp: string;
  summary: {
    total: number;
    passed: number;
    failed: number;
    skipped: number;
  };
  items: VerifyItem[];
}

interface VerifyDashboardProps {
  taskId?: string;
  className?: string;
}

export default function VerifyDashboard({ taskId, className = '' }: VerifyDashboardProps) {
  const [report, setReport] = useState<VerifyReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!taskId) return;

    const fetchReport = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/reports/${taskId}`);
        if (!res.ok) {
          if (res.status === 404) {
            setError(`验证报告不存在: ${taskId}`);
          } else {
            throw new Error(`API error: ${res.status}`);
          }
        } else {
          const data = await res.json();
          setReport(data);
        }
      } catch (err) {
        console.error('Failed to fetch verify report:', err);
        setError('无法加载验证报告');
      } finally {
        setLoading(false);
      }
    };

    fetchReport();
  }, [taskId]);

  if (!taskId) {
    return (
      <div className={`bg-[#0d1117] rounded-lg border border-[#21262d] p-4 ${className}`}>
        <div className="text-[#6e7681] text-sm">请提供任务ID以查看验证报告</div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={`bg-[#0d1117] rounded-lg border border-[#21262d] p-4 ${className}`}>
        <div className="text-[#6e7681] text-sm">加载验证报告中...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={`bg-[#0d1117] rounded-lg border border-[#21262d] p-4 ${className}`}>
        <div className="text-red-400 text-sm">{error}</div>
      </div>
    );
  }

  if (!report) {
    return (
      <div className={`bg-[#0d1117] rounded-lg border border-[#21262d] p-4 ${className}`}>
        <div className="text-[#6e7681] text-sm">未找到验证报告</div>
      </div>
    );
  }

  const { summary, items, timestamp } = report;
  const passRate = summary.total > 0 ? Math.round((summary.passed / summary.total) * 100) : 0;

  const getProgressBarColor = (rate: number) => {
    if (rate >= 80) return 'bg-green-500';
    if (rate >= 50) return 'bg-yellow-500';
    return 'bg-red-500';
  };

  const formatDate = (dateString: string) => {
    try {
      const date = new Date(dateString);
      return date.toLocaleString('zh-CN');
    } catch {
      return dateString;
    }
  };

  return (
    <div className={`bg-[#0d1117] rounded-xl border border-[#30363d] overflow-hidden ${className}`}>
      <div className="px-4 py-3 border-b border-[#21262d] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-lg">📊</span>
          <span className="font-semibold text-white text-sm">验证仪表盘</span>
          <span className="text-xs text-[#6e7681]">任务: {taskId}</span>
        </div>
        <div className="text-xs text-[#6e7681]">
          {formatDate(timestamp)}
        </div>
      </div>

      <div className="p-4">
        {/* 概览卡片 */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
            <div className="text-xs text-[#6e7681] mb-1">总通过率</div>
            <div className="text-2xl font-bold text-white">{passRate}%</div>
            <div className="mt-2">
              <ProgressBar value={passRate} color={getProgressBarColor(passRate)} />
            </div>
          </div>

          <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
            <div className="text-xs text-[#6e7681] mb-1">通过</div>
            <div className="text-2xl font-bold text-green-400">{summary.passed}</div>
            <div className="text-xs text-[#6e7681] mt-1">项验证</div>
          </div>

          <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
            <div className="text-xs text-[#6e7681] mb-1">失败</div>
            <div className="text-2xl font-bold text-red-400">{summary.failed}</div>
            <div className="text-xs text-[#6e7681] mt-1">项验证</div>
          </div>

          <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
            <div className="text-xs text-[#6e7681] mb-1">跳过</div>
            <div className="text-2xl font-bold text-gray-400">{summary.skipped}</div>
            <div className="text-xs text-[#6e7681] mt-1">项验证</div>
          </div>
        </div>

        {/* 失败项列表 */}
        {summary.failed > 0 && (
          <div className="mb-6">
            <div className="flex items-center gap-2 mb-3">
              <span className="text-lg">❌</span>
              <span className="font-semibold text-white text-sm">失败项详情</span>
              <span className="text-xs text-red-400">({summary.failed} 项)</span>
            </div>
            <div className="space-y-3">
              {items
                .filter(item => item.status === 'fail')
                .map(item => (
                  <div
                    key={item.id}
                    className="bg-red-500/10 border border-red-500/30 rounded-lg p-4"
                  >
                    <div className="flex items-start justify-between mb-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs px-2 py-0.5 rounded bg-red-500/20 text-red-400">失败</span>
                          <span className="font-medium text-white">{item.description}</span>
                        </div>
                        <div className="text-xs text-[#6e7681] mt-1">ID: {item.id}</div>
                      </div>
                      <div className="text-xs px-2 py-0.5 rounded bg-gray-500/20 text-gray-400">
                        {item.type}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
                      <div>
                        <div className="text-xs text-[#6e7681] mb-1">预期</div>
                        <div className="text-xs bg-[#0d1117] border border-[#21262d] rounded p-2 font-mono whitespace-pre-wrap">
                          {item.expected}
                        </div>
                      </div>
                      <div>
                        <div className="text-xs text-[#6e7681] mb-1">实际</div>
                        <div className="text-xs bg-[#0d1117] border border-[#21262d] rounded p-2 font-mono whitespace-pre-wrap text-red-400">
                          {item.actual}
                        </div>
                      </div>
                    </div>
                    {item.verify_command && (
                      <div className="mt-3">
                        <div className="text-xs text-[#6e7681] mb-1">验证命令</div>
                        <div className="text-xs bg-[#0d1117] border border-[#21262d] rounded p-2 font-mono whitespace-pre-wrap">
                          {item.verify_command}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* 跳过项列表 */}
        {summary.skipped > 0 && (
          <div className="mb-6">
            <div className="flex items-center gap-2 mb-3">
              <span className="text-lg">⏭️</span>
              <span className="font-semibold text-white text-sm">跳过项</span>
              <span className="text-xs text-gray-400">({summary.skipped} 项)</span>
            </div>
            <div className="space-y-2">
              {items
                .filter(item => item.status === 'skip')
                .map(item => (
                  <div
                    key={item.id}
                    className="bg-gray-500/10 border border-gray-500/30 rounded-lg p-3"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs px-2 py-0.5 rounded bg-gray-500/20 text-gray-400">跳过</span>
                          <span className="font-medium text-white">{item.description}</span>
                        </div>
                        <div className="text-xs text-[#6e7681] mt-1">ID: {item.id}</div>
                      </div>
                      <div className="text-xs px-2 py-0.5 rounded bg-gray-500/20 text-gray-400">
                        {item.type}
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* 所有验证项表格 */}
        <div>
          <div className="flex items-center gap-2 mb-3">
            <span className="text-lg">📋</span>
            <span className="font-semibold text-white text-sm">所有验证项</span>
            <span className="text-xs text-[#6e7681]">({summary.total} 项)</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#21262d]">
                  <th className="text-left py-2 px-3 text-[#6e7681] font-medium">状态</th>
                  <th className="text-left py-2 px-3 text-[#6e7681] font-medium">ID</th>
                  <th className="text-left py-2 px-3 text-[#6e7681] font-medium">描述</th>
                  <th className="text-left py-2 px-3 text-[#6e7681] font-medium">类型</th>
                </tr>
              </thead>
              <tbody>
                {items.map(item => (
                  <tr key={item.id} className="border-b border-[#21262d]/50 hover:bg-[#161b22]">
                    <td className="py-2 px-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs ${
                        item.status === 'pass' 
                          ? 'bg-green-500/20 text-green-400' 
                          : item.status === 'fail'
                          ? 'bg-red-500/20 text-red-400'
                          : 'bg-gray-500/20 text-gray-400'
                      }`}>
                        {item.status === 'pass' ? '通过' : item.status === 'fail' ? '失败' : '跳过'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-[#8b949e] font-mono">{item.id}</td>
                    <td className="py-2 px-3 text-white">{item.description}</td>
                    <td className="py-2 px-3 text-[#8b949e]">{item.type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}