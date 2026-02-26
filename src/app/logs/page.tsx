'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useConsole } from '@/lib/console-provider';
import Card from '@/components/Card';

interface LogEntry {
  id: string;
  timestamp: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  source?: string;
}

type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'all';

const LOG_LEVELS: { value: LogLevel; label: string; color: string }[] = [
  { value: 'all', label: 'All', color: 'text-[#8b949e]' },
  { value: 'debug', label: 'Debug', color: 'text-gray-400' },
  { value: 'info', label: 'Info', color: 'text-blue-400' },
  { value: 'warn', label: 'Warn', color: 'text-yellow-400' },
  { value: 'error', label: 'Error', color: 'text-red-400' },
];

const MAX_LOGS = 1000;

export default function LogsPage() {
  const { connected, command } = useConsole();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState<LogLevel>('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const [cursor, setCursor] = useState<string | number | null>(null);
  const [loading, setLoading] = useState(true);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Poll logs.tail and parse JSON lines
  useEffect(() => {
    if (!connected) return;

    let stopped = false;

    function parseLine(line: string, idx: number): LogEntry | null {
      try {
        const obj = JSON.parse(line);
        const meta = obj._meta || {};
        const date = meta.date || new Date().toISOString();
        const levelName = (meta.logLevelName || 'INFO').toLowerCase();
        const msg = obj['0'] ?? '';
        const source = meta.path?.fileName || meta.path?.file || undefined;
        return {
          id: `${date}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: date,
          level: (['debug','info','warn','error'].includes(levelName) ? levelName : 'info') as 'debug' | 'info' | 'warn' | 'error',
          message: typeof msg === 'string' ? msg : JSON.stringify(msg),
          source,
        };
      } catch (e) {
        // Fallback: treat raw line as info
        return {
          id: `${Date.now()}-${idx}`,
          timestamp: new Date().toISOString(),
          level: 'info',
          message: line,
        } as LogEntry;
      }
    }

    async function load(initial = false) {
      try {
        const params: any = initial ? { limit: 100 } : { cursor, limit: 50 };
        const result: any = await command('main', 'logs.tail', params);
        const lines: string[] = result?.lines || [];
        const nextCursor = result?.cursor ?? null;
        if (lines.length > 0) {
          const entries: LogEntry[] = lines.map((ln, i) => parseLine(ln, i)).filter((e): e is LogEntry => !!e);
          setLogs(prev => {
            const merged = [...prev, ...entries];
            return merged.length > MAX_LOGS ? merged.slice(-MAX_LOGS) : merged;
          });
        }
        if (nextCursor !== null && nextCursor !== undefined) setCursor(nextCursor);
      } catch (err) {
        console.error('logs.tail failed:', err);
      } finally {
        setLoading(false);
      }
    }

    // initial load
    load(true);
    const timer = setInterval(() => !stopped && load(false), 4000);
    return () => { stopped = true; clearInterval(timer); };
  }, [connected, command, cursor]);

  // Auto-scroll handler
  const handleScroll = useCallback(() => {
    if (!containerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = containerRef.current;
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 50;
    setAutoScroll(isAtBottom);
  }, []);

  // Scroll to bottom when auto-scroll is enabled
  useEffect(() => {
    if (autoScroll) {
      logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScroll]);

  // Filter logs
  const filteredLogs = levelFilter === 'all'
    ? logs
    : logs.filter(log => log.level === levelFilter);

  // Format timestamp
  const formatTime = (ts: string) => {
    return new Date(ts).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      fractionalSecondDigits: 3,
    });
  };

  // Get level color
  const getLevelColor = (level: string) => {
    switch (level) {
      case 'debug': return 'text-gray-400';
      case 'info': return 'text-blue-400';
      case 'warn': return 'text-yellow-400';
      case 'error': return 'text-red-400';
      default: return 'text-[#8b949e]';
    }
  };

  // Get level badge style
  const getLevelBadge = (level: string) => {
    switch (level) {
      case 'debug': return 'bg-gray-500/15 text-gray-400 border-gray-500/30';
      case 'info': return 'bg-blue-500/15 text-blue-400 border-blue-500/30';
      case 'warn': return 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30';
      case 'error': return 'bg-red-500/15 text-red-400 border-red-500/30';
      default: return 'bg-gray-500/15 text-gray-400 border-gray-500/30';
    }
  };

  // Clear logs
  const clearLogs = () => {
    setLogs([]);
  };

  // Scroll to bottom button
  const scrollToBottom = () => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    setAutoScroll(true);
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">📜 日志查看器</h1>
          <p className="text-sm text-[#8b949e] mt-1">
            {filteredLogs.length} 条日志 · {connected ? '已连接' : '未连接'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Connection indicator */}
          <div className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs ${
            connected
              ? 'bg-green-500/10 text-green-400 border border-green-500/30'
              : 'bg-red-500/10 text-red-400 border border-red-500/30'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-green-400' : 'bg-red-400'}`} />
            {connected ? 'Live' : 'Disconnected'}
          </div>
        </div>
      </div>

      {/* Controls */}
      <Card hover={false}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Level filter */}
          <div className="flex items-center gap-1">
            {LOG_LEVELS.map(level => (
              <button
                key={level.value}
                onClick={() => setLevelFilter(level.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  levelFilter === level.value
                    ? 'bg-[#21262d] text-white border border-[#30363d]'
                    : 'text-[#8b949e] hover:text-white hover:bg-[#21262d]'
                }`}
              >
                {level.label}
              </button>
            ))}
          </div>

          {/* Actions */}
          <div className="flex items-center gap-2">
            {!autoScroll && (
              <button
                onClick={scrollToBottom}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-purple-500/20 text-purple-400 hover:bg-purple-500/30"
              >
                ↓ Scroll to bottom
              </button>
            )}
            <button
              onClick={clearLogs}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-[#8b949e] hover:text-white hover:bg-[#21262d]"
            >
              Clear
            </button>
          </div>
        </div>
      </Card>

      {/* Logs container */}
      <Card className="min-h-[60vh]" hover={false}>
        <div
          ref={containerRef}
          onScroll={handleScroll}
          className="h-[60vh] overflow-y-auto font-mono text-xs space-y-1"
        >
          {filteredLogs.length === 0 ? (
            <div className="text-center text-[#6e7681] py-20">
              {logs.length === 0 ? 'Waiting for logs...' : 'No logs match the current filter'}
            </div>
          ) : (
            filteredLogs.map(log => (
              <div
                key={log.id}
                className="flex items-start gap-3 px-2 py-1.5 hover:bg-[#21262d] rounded group"
              >
                {/* Timestamp */}
                <span className="text-[#6e7681] shrink-0 w-24">
                  {formatTime(log.timestamp)}
                </span>

                {/* Level */}
                <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium border ${getLevelBadge(log.level)}`}>
                  {log.level.toUpperCase()}
                </span>

                {/* Source */}
                {log.source && (
                  <span className="text-purple-400 shrink-0">
                    [{log.source}]
                  </span>
                )}

                {/* Message */}
                <span className={`${getLevelColor(log.level)} break-all`}>
                  {log.message}
                </span>
              </div>
            ))
          )}
          <div ref={logsEndRef} />
        </div>
      </Card>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">Total</div>
          <div className="text-2xl font-bold text-white mt-1">{logs.length}</div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">Errors</div>
          <div className="text-2xl font-bold text-red-400 mt-1">
            {logs.filter(l => l.level === 'error').length}
          </div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">Warnings</div>
          <div className="text-2xl font-bold text-yellow-400 mt-1">
            {logs.filter(l => l.level === 'warn').length}
          </div>
        </Card>
        <Card>
          <div className="text-xs text-[#8b949e] uppercase tracking-wider">Info</div>
          <div className="text-2xl font-bold text-blue-400 mt-1">
            {logs.filter(l => l.level === 'info').length}
          </div>
        </Card>
      </div>
    </div>
  );
}
