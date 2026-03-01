'use client';

import { useEffect, useMemo, useState } from 'react';

import ProgressBar from '@/components/ProgressBar';
import type { Finding, VerifyResult, VerifySummary } from '@/types';

type VerifyTrendProps = {
  taskId?: string;
  className?: string;
};

type VerifyResultsResponse = {
  results: VerifyResult[];
  summary: VerifySummary;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function safeString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function safeBoolean(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

function safeNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function severityRank(sev: Finding['severity']): number {
  if (sev === 'high') return 0;
  if (sev === 'medium') return 1;
  return 2;
}

function formatDate(dateString: string): string {
  try {
    const d = new Date(dateString);
    if (Number.isNaN(d.getTime())) return dateString;
    return d.toLocaleString('zh-CN');
  } catch {
    return dateString;
  }
}

function passRateColor(rate: number): string {
  if (rate >= 80) return 'bg-green-500';
  if (rate >= 60) return 'bg-yellow-500';
  return 'bg-red-500';
}

function typeLabel(t: VerifyResult['type']): string {
  if (t === 'verify') return '验证';
  if (t === 'judge') return '评审';
  return '反思';
}

function parseFinding(v: unknown): Finding | null {
  if (!isRecord(v)) return null;
  const severityRaw = safeString(v.severity)?.toLowerCase().trim();
  const severity: Finding['severity'] =
    severityRaw === 'high' || severityRaw === 'medium' || severityRaw === 'low' ? severityRaw : 'low';
  const file = safeString(v.file)?.trim();
  const issue = safeString(v.issue)?.trim();
  if (!file || !issue) return null;
  const line = safeNumber(v.line);
  return {
    severity,
    file,
    issue,
    line: line !== null && line > 0 ? Math.trunc(line) : undefined,
  };
}

function parseVerifyResult(v: unknown): VerifyResult | null {
  if (!isRecord(v)) return null;
  const taskId = safeString(v.taskId)?.trim();
  const timestamp = safeString(v.timestamp)?.trim();
  const typeRaw = safeString(v.type)?.toLowerCase().trim();
  const pass = safeBoolean(v.pass);

  if (!taskId || !timestamp || pass === null) return null;
  if (typeRaw !== 'verify' && typeRaw !== 'judge' && typeRaw !== 'reflexion') return null;

  const overall = safeNumber(v.overall) ?? undefined;
  const reflexionRounds = safeNumber(v.reflexionRounds);

  const scoresRaw = v.scores;
  let scores: Record<string, number> | undefined;
  if (isRecord(scoresRaw)) {
    const out: Record<string, number> = {};
    for (const [k, raw] of Object.entries(scoresRaw)) {
      const n = safeNumber(raw);
      if (n === null) continue;
      out[k] = n;
    }
    scores = Object.keys(out).length > 0 ? out : undefined;
  }

  const findingsRaw = v.findings;
  let findings: Finding[] | undefined;
  if (Array.isArray(findingsRaw)) {
    const out: Finding[] = [];
    for (const it of findingsRaw) {
      const f = parseFinding(it);
      if (f) out.push(f);
    }
    out.sort((a, b) => {
      const ra = severityRank(a.severity);
      const rb = severityRank(b.severity);
      if (ra !== rb) return ra - rb;
      if (a.file !== b.file) return a.file.localeCompare(b.file);
      return (a.line ?? 0) - (b.line ?? 0);
    });
    findings = out.length > 0 ? out : undefined;
  }

  return {
    taskId,
    timestamp,
    type: typeRaw,
    pass,
    scores,
    overall,
    findings,
    reflexionRounds:
      reflexionRounds !== null && reflexionRounds >= 0 ? Math.trunc(reflexionRounds) : undefined,
  };
}

function parseVerifyResultsResponse(v: unknown): VerifyResultsResponse | null {
  if (!isRecord(v)) return null;
  const resultsRaw = v.results;
  const summaryRaw = v.summary;
  if (!Array.isArray(resultsRaw) || !isRecord(summaryRaw)) return null;

  const results: VerifyResult[] = [];
  for (const it of resultsRaw) {
    const r = parseVerifyResult(it);
    if (r) results.push(r);
  }

  const total = safeNumber(summaryRaw.total);
  const passed = safeNumber(summaryRaw.passed);
  const failed = safeNumber(summaryRaw.failed);
  const avgScore = safeNumber(summaryRaw.avgScore);
  if (total === null || passed === null || failed === null || avgScore === null) return null;

  return {
    results,
    summary: {
      total: Math.trunc(total),
      passed: Math.trunc(passed),
      failed: Math.trunc(failed),
      avgScore,
    },
  };
}

function buildRadarPoints(values: number[], cx: number, cy: number, r: number): string {
  const n = values.length;
  const pts: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const angle = (Math.PI * 2 * i) / n - Math.PI / 2;
    const rr = (clamp(values[i] ?? 0, 0, 10) / 10) * r;
    const x = cx + Math.cos(angle) * rr;
    const y = cy + Math.sin(angle) * rr;
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return pts.join(' ');
}

export default function VerifyTrend({ taskId, className = '' }: VerifyTrendProps) {
  const [data, setData] = useState<VerifyResultsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      setError(null);
      try {
        const url = taskId ? `/api/verify-results?taskId=${encodeURIComponent(taskId)}` : '/api/verify-results';
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) {
          if (res.status === 400) {
            const d = (await res.json()) as unknown;
            const msg = isRecord(d) ? safeString(d.error) : null;
            setError(msg ? `参数错误：${msg}` : '参数错误');
            return;
          }
          if (res.status === 404) {
            setError('未找到验证结果');
            return;
          }
          setError(`API 错误：${res.status}`);
          return;
        }

        const raw = (await res.json()) as unknown;
        const parsed = parseVerifyResultsResponse(raw);
        if (!parsed) {
          setError('返回数据格式不正确');
          return;
        }
        setData(parsed);

        // 默认选中最新一条（若存在）
        if (parsed.results.length > 0) {
          const latest = [...parsed.results].sort(
            (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
          )[0];
          setSelectedKey(`${latest.taskId}::${latest.type}::${latest.timestamp}`);
        } else {
          setSelectedKey(null);
        }
      } catch (e) {
        console.error('Failed to fetch verify results:', e);
        setError('无法加载验证结果');
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [taskId]);

  const resultsSorted = useMemo(() => {
    const list = data?.results ?? [];
    return [...list].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [data]);

  const selected = useMemo(() => {
    if (!selectedKey) return null;
    return (data?.results ?? []).find((r) => `${r.taskId}::${r.type}::${r.timestamp}` === selectedKey) ?? null;
  }, [data, selectedKey]);

  const summary = data?.summary ?? { total: 0, passed: 0, failed: 0, avgScore: 0 };
  const passRate = summary.total > 0 ? Math.round((summary.passed / summary.total) * 100) : 0;

  const radarDims = useMemo(
    () =>
      [
        'correctness',
        'completeness',
        'code_quality',
        'error_handling',
        'security',
        'performance',
        'maintainability',
        'testing',
      ] as const,
    []
  );

  const radarValues = useMemo(() => {
    if (!selected?.scores) return null;
    return radarDims.map((k) => clamp(selected.scores?.[k] ?? 0, 0, 10));
  }, [radarDims, selected]);

  return (
    <div className={`bg-[#0d1117] rounded-xl border border-[#30363d] overflow-hidden ${className}`}> 
      <div className="px-4 py-3 border-b border-[#21262d] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-lg">📈</span>
          <span className="font-semibold text-white text-sm">验证趋势</span>
          {taskId && <span className="text-xs text-[#6e7681]">任务: {taskId}</span>}
        </div>
        <div className="text-xs text-[#6e7681]">来源: reports/</div>
      </div>

      <div className="p-4">
        {loading && <div className="text-[#6e7681] text-sm">加载中...</div>}
        {!loading && error && <div className="text-red-400 text-sm">{error}</div>}

        {!loading && !error && (
          <>
            {/* 总览卡片 */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
              <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
                <div className="text-xs text-[#6e7681] mb-1">通过率</div>
                <div className="text-2xl font-bold text-white">{passRate}%</div>
                <div className="mt-2">
                  <ProgressBar value={passRate} color={passRateColor(passRate)} />
                </div>
              </div>
              <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
                <div className="text-xs text-[#6e7681] mb-1">平均分（overall）</div>
                <div className="text-2xl font-bold text-white">{summary.avgScore.toFixed(2)}</div>
                <div className="text-xs text-[#6e7681] mt-1">仅统计包含 overall 的结果</div>
              </div>
              <div className="bg-[#161b22] rounded-lg border border-[#21262d] p-4">
                <div className="text-xs text-[#6e7681] mb-1">总结果数</div>
                <div className="text-2xl font-bold text-white">{summary.total}</div>
                <div className="text-xs text-[#6e7681] mt-1">
                  通过 {summary.passed} / 失败 {summary.failed}
                </div>
              </div>
            </div>

            {/* 趋势表格 */}
            <div className="mb-6">
              <div className="flex items-center gap-2 mb-3">
                <span className="text-lg">🗓️</span>
                <span className="font-semibold text-white text-sm">按时间排列</span>
                <span className="text-xs text-[#6e7681]">（点击行查看详情）</span>
              </div>
              {resultsSorted.length === 0 ? (
                <div className="bg-[#161b22] border border-[#21262d] rounded-lg p-4 text-[#6e7681] text-sm">
                  reports/ 下暂无可用 JSON 报告
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-[#21262d]">
                        <th className="text-left py-2 px-3 text-[#6e7681] font-medium">时间</th>
                        <th className="text-left py-2 px-3 text-[#6e7681] font-medium">任务</th>
                        <th className="text-left py-2 px-3 text-[#6e7681] font-medium">类型</th>
                        <th className="text-left py-2 px-3 text-[#6e7681] font-medium">结果</th>
                        <th className="text-left py-2 px-3 text-[#6e7681] font-medium">overall</th>
                        <th className="text-left py-2 px-3 text-[#6e7681] font-medium">findings</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resultsSorted.map((r) => {
                        const key = `${r.taskId}::${r.type}::${r.timestamp}`;
                        const selectedRow = key === selectedKey;
                        const high = (r.findings ?? []).filter((f) => f.severity === 'high').length;
                        const med = (r.findings ?? []).filter((f) => f.severity === 'medium').length;
                        const low = (r.findings ?? []).filter((f) => f.severity === 'low').length;
                        return (
                          <tr
                            key={key}
                            className={`border-b border-[#21262d]/50 hover:bg-[#161b22] cursor-pointer ${
                              selectedRow ? 'bg-[#161b22]' : ''
                            }`}
                            onClick={() => setSelectedKey(selectedRow ? null : key)}
                          >
                            <td className="py-2 px-3 text-[#8b949e]">{formatDate(r.timestamp)}</td>
                            <td className="py-2 px-3 text-white font-mono">{r.taskId}</td>
                            <td className="py-2 px-3 text-[#8b949e]">{typeLabel(r.type)}</td>
                            <td className="py-2 px-3">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-xs ${
                                  r.pass ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'
                                }`}
                              >
                                {r.pass ? '通过' : '失败'}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-[#8b949e]">{typeof r.overall === 'number' ? r.overall.toFixed(2) : '-'}</td>
                            <td className="py-2 px-3 text-[#8b949e]">
                              {(r.findings?.length ?? 0) > 0 ? (
                                <span className="text-xs">
                                  <span className={high > 0 ? 'text-red-400' : ''}>H:{high}</span>{' '}
                                  <span className={med > 0 ? 'text-yellow-400' : ''}>M:{med}</span>{' '}
                                  <span className={low > 0 ? 'text-[#8b949e]' : ''}>L:{low}</span>
                                </span>
                              ) : (
                                '-'
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* 详情面板 */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <span className="text-lg">🧩</span>
                <span className="font-semibold text-white text-sm">详情</span>
              </div>

              {!selected ? (
                <div className="bg-[#161b22] border border-[#21262d] rounded-lg p-4 text-[#6e7681] text-sm">
                  请选择上方某条记录
                </div>
              ) : (
                <div className="bg-[#161b22] border border-[#21262d] rounded-lg p-4">
                  <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 mb-4">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-white font-mono">{selected.taskId}</span>
                      <span className="text-xs px-2 py-0.5 rounded bg-gray-500/20 text-gray-300">{typeLabel(selected.type)}</span>
                      <span
                        className={`text-xs px-2 py-0.5 rounded ${
                          selected.pass ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'
                        }`}
                      >
                        {selected.pass ? '通过' : '失败'}
                      </span>
                      {typeof selected.overall === 'number' && (
                        <span className="text-xs text-[#8b949e]">overall: {selected.overall.toFixed(2)}</span>
                      )}
                      {typeof selected.reflexionRounds === 'number' && (
                        <span className="text-xs text-[#8b949e]">rounds: {selected.reflexionRounds}</span>
                      )}
                    </div>
                    <div className="text-xs text-[#6e7681]">{formatDate(selected.timestamp)}</div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* 雷达图（judge 8维度） */}
                    <div className="bg-[#0d1117] border border-[#21262d] rounded-lg p-4">
                      <div className="text-xs text-[#6e7681] mb-2">8 维度评分（SVG 雷达图）</div>
                      {!radarValues ? (
                        <div className="text-[#6e7681] text-sm">该记录无 scores</div>
                      ) : (
                        <div className="flex gap-4 items-start">
                          <svg width="240" height="240" viewBox="0 0 240 240" className="shrink-0">
                            {(() => {
                              const cx = 120;
                              const cy = 120;
                              const radius = 86;
                              const rings = [0.2, 0.4, 0.6, 0.8, 1.0];
                              const n = radarValues.length;
                              const axisPts: Array<{ x: number; y: number }> = [];
                              for (let i = 0; i < n; i += 1) {
                                const angle = (Math.PI * 2 * i) / n - Math.PI / 2;
                                axisPts.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius });
                              }
                              const poly = buildRadarPoints(radarValues, cx, cy, radius);
                              return (
                                <>
                                  {rings.map((k) => {
                                    const pts = buildRadarPoints(new Array(n).fill(10 * k), cx, cy, radius);
                                    return (
                                      <polygon
                                        key={k}
                                        points={pts}
                                        fill="none"
                                        stroke="#30363d"
                                        strokeWidth="1"
                                      />
                                    );
                                  })}
                                  {axisPts.map((p, idx) => (
                                    <line
                                      key={idx}
                                      x1={cx}
                                      y1={cy}
                                      x2={p.x}
                                      y2={p.y}
                                      stroke="#30363d"
                                      strokeWidth="1"
                                    />
                                  ))}
                                  <polygon points={poly} fill="rgba(56, 189, 248, 0.18)" stroke="#38bdf8" strokeWidth="2" />
                                  {axisPts.map((p, idx) => (
                                    <circle key={idx} cx={p.x} cy={p.y} r={2} fill="#6e7681" />
                                  ))}
                                </>
                              );
                            })()}
                          </svg>
                          <div className="flex-1">
                            <div className="grid grid-cols-2 gap-2 text-xs">
                              {radarDims.map((k) => (
                                <div key={k} className="flex items-center justify-between gap-2">
                                  <span className="text-[#8b949e]">{k}</span>
                                  <span className="text-white font-mono">{(selected.scores?.[k] ?? 0).toFixed(2)}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Findings */}
                    <div className="bg-[#0d1117] border border-[#21262d] rounded-lg p-4">
                      <div className="text-xs text-[#6e7681] mb-2">Findings（按 severity 排序）</div>
                      {(!selected.findings || selected.findings.length === 0) ? (
                        <div className="text-[#6e7681] text-sm">（无）</div>
                      ) : (
                        <div className="space-y-2">
                          {selected.findings.map((f, idx) => (
                            <div
                              key={`${f.file}:${f.line ?? 0}:${idx}`}
                              className={`rounded border p-3 ${
                                f.severity === 'high'
                                  ? 'bg-red-500/10 border-red-500/30'
                                  : f.severity === 'medium'
                                  ? 'bg-yellow-500/10 border-yellow-500/30'
                                  : 'bg-gray-500/10 border-gray-500/30'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="text-white text-sm break-words">{f.issue}</div>
                                  <div className="text-xs text-[#8b949e] font-mono mt-1 break-words">
                                    {f.file}{typeof f.line === 'number' ? `:${f.line}` : ''}
                                  </div>
                                </div>
                                <span
                                  className={`shrink-0 text-xs px-2 py-0.5 rounded ${
                                    f.severity === 'high'
                                      ? 'bg-red-500/20 text-red-400'
                                      : f.severity === 'medium'
                                      ? 'bg-yellow-500/20 text-yellow-400'
                                      : 'bg-gray-500/20 text-gray-300'
                                  }`}
                                >
                                  {f.severity}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
