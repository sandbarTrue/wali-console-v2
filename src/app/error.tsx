'use client';

import { useEffect } from 'react';

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('页面错误:', error);
  }, [error]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0d1117] px-4">
      <div className="max-w-md w-full">
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center">
              <svg className="w-6 h-6 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
            <div>
              <h2 className="text-lg font-semibold text-white">页面加载失败</h2>
              <p className="text-sm text-[#8b949e]">抱歉，页面遇到了问题</p>
            </div>
          </div>

          <div className="bg-[#0d1117] border border-[#30363d] rounded p-3">
            <p className="text-xs text-[#8b949e] font-mono break-all">
              {error.message || '未知错误'}
            </p>
            {error.digest && (
              <p className="text-xs text-[#6e7681] mt-2">
                错误 ID: {error.digest}
              </p>
            )}
          </div>

          <div className="flex gap-3">
            <button
              onClick={reset}
              className="flex-1 px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white text-sm font-medium rounded transition-colors"
            >
              重试
            </button>
            <button
              onClick={() => window.location.href = '/dash/'}
              className="flex-1 px-4 py-2 bg-[#21262d] hover:bg-[#30363d] text-white text-sm font-medium rounded transition-colors border border-[#30363d]"
            >
              返回首页
            </button>
          </div>

          <p className="text-xs text-[#6e7681] text-center">
            如果问题持续，请联系技术支持
          </p>
        </div>
      </div>
    </div>
  );
}
