'use client';

import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import VerifyTrend from '@/components/VerifyTrend';
import { useAgentState } from '@/lib/console-provider';

function resultBadge(result: string): { text: string; className: string } {
  switch (result) {
    case 'PASS':
      return { text: '通过', className: 'bg-green-500/15 text-green-400 border-green-500/30' };
    case 'FAIL':
      return { text: '失败', className: 'bg-red-500/15 text-red-400 border-red-500/30' };
    default:
      return { text: '未知', className: 'bg-gray-500/15 text-gray-400 border-gray-500/30' };
  }
}

export default function VerifyPage() {
  const agent = useAgentState('main');
  const [selectedReport, setSelectedReport] = useState<any | null>(null);

  const verifyReports: any[] = (agent as any)?.verify_reports || (agent as any)?.wali_status?.verify_reports || [];

  // WebSocket 实时推送，无需轮询

  return (
    <div className="space-y-6">
      <VerifyTrend />

      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-white">📋 验收报告</h1>
        <p className="text-sm text-[#8b949e] mt-1">
          共 {verifyReports.length} 份报告
        </p>
      </div>

      {/* Report List */}
      {verifyReports.length === 0 ? (
        <div className="bg-[#0d1117] rounded-xl border border-[#30363d] p-8 text-center">
          <div className="text-4xl mb-3">📭</div>
          <p className="text-[#8b949e]">暂无验收报告</p>
          <p className="text-[#6e7681] text-xs mt-1">任务完成后会自动生成验收报告</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Report List */}
          <div className="lg:col-span-4 space-y-2">
            <div className="text-xs text-[#8b949e] uppercase tracking-wider mb-3 font-medium">报告列表</div>
            {verifyReports.map((report, idx) => {
              const badge = resultBadge(report.result);
              const isSelected = selectedReport?.file === report.file;

              return (
                <div
                  key={idx}
                  onClick={() => setSelectedReport(report)}
                  className={`p-3 rounded-lg border cursor-pointer transition-all ${
                    isSelected
                      ? 'bg-[#161b22] border-purple-500/50 ring-1 ring-purple-500/20'
                      : 'bg-[#0d1117] border-[#21262d] hover:border-[#30363d]'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs text-white font-medium truncate flex-1">
                      {report.task_id || '未知任务'}
                    </span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border ${badge.className}`}>
                      {badge.text}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-[#6e7681]">
                    {report.exec_id && <span>执行: {report.exec_id}</span>}
                    {report.created_at && (
                      <span>· {new Date(report.created_at).toLocaleString('zh-CN')}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Report Detail */}
          <div className="lg:col-span-8">
            {selectedReport ? (
              <div className="bg-[#0d1117] rounded-xl border border-[#30363d] overflow-hidden">
                {/* Header */}
                <div className="px-4 py-3 border-b border-[#21262d] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span>📄</span>
                    <span className="font-semibold text-white text-sm">{selectedReport.task_id || '验收报告'}</span>
                  </div>
                  <span className={`text-[10px] px-2 py-0.5 rounded border ${resultBadge(selectedReport.result).className}`}>
                    {resultBadge(selectedReport.result).text}
                  </span>
                </div>

                {/* Meta */}
                <div className="px-4 py-2 bg-[#161b22] border-b border-[#21262d] text-[11px] text-[#6e7681] flex items-center gap-4">
                  {selectedReport.exec_id && (
                    <span>执行ID: <span className="text-white">{selectedReport.exec_id}</span></span>
                  )}
                  {selectedReport.created_at && (
                    <span>生成时间: <span className="text-white">{new Date(selectedReport.created_at).toLocaleString('zh-CN')}</span></span>
                  )}
                  <span>文件: <span className="text-cyan-400">{selectedReport.file}</span></span>
                </div>

                {/* Content */}
                <div className="p-4">
                  <div className="prose-invert max-w-none
                    [&_h1]:text-base [&_h1]:text-white [&_h1]:mt-3 [&_h1]:mb-2
                    [&_h2]:text-sm [&_h2]:text-white [&_h2]:mt-3 [&_h2]:mb-2
                    [&_h3]:text-[12px] [&_h3]:text-white [&_h3]:mt-3 [&_h3]:mb-1
                    [&_p]:text-[12px] [&_p]:text-[#8b949e] [&_p]:my-1.5 [&_p]:leading-relaxed
                    [&_ul]:text-[12px] [&_ul]:text-[#8b949e] [&_ul]:my-1 [&_ul]:pl-4
                    [&_ol]:text-[12px] [&_ol]:text-[#8b949e] [&_ol]:my-1 [&_ol]:pl-4
                    [&_li]:text-[12px] [&_li]:my-1
                    [&_code]:text-[11px] [&_code]:bg-[#21262d] [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-cyan-300
                    [&_pre]:text-[11px] [&_pre]:bg-[#0d1117] [&_pre]:p-3 [&_pre]:rounded [&_pre]:border [&_pre]:border-[#21262d] [&_pre]:overflow-x-auto
                    [&_strong]:text-white
                    [&_a]:text-cyan-400 [&_a]:underline [&_a:hover]:text-cyan-300
                    [&_table]:text-[11px] [&_table]:w-full [&_table]:border-collapse
                    [&_th]:text-left [&_th]:text-[#8b949e] [&_th]:border-b [&_th]:border-[#21262d] [&_th]:px-2 [&_th]:py-1
                    [&_td]:text-[#8b949e] [&_td]:border-b [&_td]:border-[#21262d] [&_td]:px-2 [&_td]:py-1
                    [&_hr]:border-[#21262d] [&_hr]:my-3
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
                      {selectedReport.content || ''}
                    </ReactMarkdown>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center h-64 bg-[#0d1117] rounded-xl border border-[#30363d] text-[#6e7681] text-sm">
                ← 选择一个报告查看详情
              </div>
            )}
          </div>
        </div>
      )}

      {/* Info Card */}
      <div className="bg-[#0d1117] rounded-lg border border-[#21262d] p-4">
        <div className="text-xs text-[#8b949e] font-medium mb-2">📋 验收报告说明</div>
        <div className="space-y-1 text-[11px] text-[#6e7681]">
          <p>• 验收报告在每个任务的执行完成后自动生成</p>
          <p>• 报告包含：执行步骤、检查结果、变更文件列表</p>
          <p>• 报告格式：Markdown，存储在 verify-reports/ 目录</p>
        </div>
      </div>
    </div>
  );
}
