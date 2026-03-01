import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

import type { Finding, VerifyResult, VerifySummary } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function reportsDir(): string {
  return path.join(process.cwd(), 'reports');
}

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

function toIsoTimestamp(v: unknown, fallback: string): string {
  const s = safeString(v);
  if (!s) return fallback;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return fallback;
  return new Date(t).toISOString();
}

function sanitizeTaskId(taskId: string): string {
  const trimmed = taskId.trim();
  if (!trimmed) throw new Error('taskId is required');
  // 与 plans/reports 的限制保持一致，避免路径穿越
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) throw new Error('invalid taskId');
  return trimmed;
}

function parseTaskIdFromFilename(file: string): string | null {
  const verify = /^task-(.+)-report\.json$/i.exec(file);
  if (verify?.[1]) return String(verify[1]);
  const judge = /^(.+)-judge-report\.json$/i.exec(file);
  if (judge?.[1]) return String(judge[1]);
  const reflexion = /^(.+)-reflexion-report\.json$/i.exec(file);
  if (reflexion?.[1]) return String(reflexion[1]);
  return null;
}

function inferTypeFromFilename(file: string): VerifyResult['type'] | null {
  if (/^task-.+-report\.json$/i.test(file)) return 'verify';
  if (/-judge-report\.json$/i.test(file)) return 'judge';
  if (/-reflexion-report\.json$/i.test(file)) return 'reflexion';
  return null;
}

function normalizeFindings(v: unknown): Finding[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const sevRank: Record<string, number> = { high: 0, medium: 1, low: 2 };

  const out: Finding[] = [];
  for (const it of v) {
    if (!isRecord(it)) continue;
    const severityRaw = safeString(it.severity)?.toLowerCase().trim();
    const severity: Finding['severity'] =
      severityRaw === 'high' || severityRaw === 'medium' || severityRaw === 'low' ? severityRaw : 'low';
    const file = safeString(it.file)?.trim() || 'unknown';
    const issue = safeString(it.issue)?.trim() || 'unspecified';
    const lineRaw = it.line;
    const lineNum = typeof lineRaw === 'number' && Number.isFinite(lineRaw) ? Math.trunc(lineRaw) : undefined;
    const line = lineNum && lineNum > 0 ? lineNum : undefined;
    out.push({ severity, file, line, issue });
  }
  out.sort((a, b) => {
    const ra = sevRank[a.severity] ?? 9;
    const rb = sevRank[b.severity] ?? 9;
    if (ra !== rb) return ra - rb;
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    return (a.line ?? 0) - (b.line ?? 0);
  });
  return out;
}

function normalizeScores(v: unknown): Record<string, number> | undefined {
  if (!isRecord(v)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, raw] of Object.entries(v)) {
    const n = safeNumber(raw);
    if (n === null) continue;
    out[k] = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeVerifyResult(
  file: string,
  parsed: unknown,
  fallbackTaskId: string | null,
  fallbackTimestamp: string
): VerifyResult | null {
  if (!isRecord(parsed)) return null;

  const taskId = safeString(parsed.taskId)?.trim() || fallbackTaskId || '';
  if (!taskId) return null;

  const typeFromFile = inferTypeFromFilename(file);
  const typeRaw = safeString(parsed.type)?.toLowerCase().trim();
  const type: VerifyResult['type'] =
    typeRaw === 'verify' || typeRaw === 'judge' || typeRaw === 'reflexion' ? typeRaw : (typeFromFile || 'verify');

  const timestamp = toIsoTimestamp(parsed.timestamp, fallbackTimestamp);

  // pass 规则：优先 report.pass，其次 verify summary.failed，再兜底 overall/threshold
  const passBool = safeBoolean(parsed.pass);
  let pass = passBool ?? false;

  if (passBool === null) {
    const summary = isRecord(parsed.summary) ? parsed.summary : null;
    const failed = summary ? safeNumber(summary.failed) : null;
    if (failed !== null) {
      pass = failed <= 0;
    } else {
      const overall = safeNumber(parsed.overall);
      const threshold = safeNumber(parsed.threshold);
      if (overall !== null && threshold !== null) pass = overall >= threshold;
    }
  }

  const overall = safeNumber(parsed.overall) ?? undefined;
  const scores = normalizeScores(parsed.scores);
  const findings = normalizeFindings(parsed.findings);
  const reflexionRoundsRaw = safeNumber(parsed.reflexionRounds);
  const reflexionRounds =
    reflexionRoundsRaw !== null && reflexionRoundsRaw >= 0 ? Math.trunc(reflexionRoundsRaw) : undefined;

  return {
    taskId,
    timestamp,
    type,
    pass,
    scores,
    overall,
    findings,
    reflexionRounds,
  };
}

function summarize(results: VerifyResult[]): VerifySummary {
  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const failed = total - passed;
  const scored = results.map((r) => r.overall).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const avgScore = scored.length > 0 ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 100) / 100 : 0;
  return { total, passed, failed, avgScore };
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const taskIdParam = url.searchParams.get('taskId');

  let taskIdFilter: string | null = null;
  if (taskIdParam !== null) {
    try {
      taskIdFilter = sanitizeTaskId(taskIdParam);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'invalid_taskId';
      return NextResponse.json({ error: msg }, { status: 400 });
    }
  }

  const dir = reportsDir();
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (e: unknown) {
    const code = isRecord(e) ? safeString(e.code) : null;
    if (code === 'ENOENT') {
      const empty: VerifyResult[] = [];
      return NextResponse.json({ results: empty, summary: summarize(empty) });
    }
    return NextResponse.json({ error: 'read_reports_dir_failed' }, { status: 500 });
  }

  const jsonFiles = files.filter((f) => f.toLowerCase().endsWith('.json'));
  const entries = await Promise.all(
    jsonFiles.map(async (file) => {
      const fp = path.join(dir, file);
      const fallbackTaskId = parseTaskIdFromFilename(file);
      try {
        const [raw, st] = await Promise.all([fs.readFile(fp, 'utf8'), fs.stat(fp)]);
        const parsed = JSON.parse(raw) as unknown;
        const fallbackTimestamp = st.mtime.toISOString();
        const normalized = normalizeVerifyResult(file, parsed, fallbackTaskId, fallbackTimestamp);
        if (!normalized) return null;
        return normalized;
      } catch {
        // 单个文件失败不影响整体
        return null;
      }
    })
  );

  const allResults = entries
    .filter((x): x is VerifyResult => x !== null)
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const results = taskIdFilter ? allResults.filter((r) => r.taskId === taskIdFilter) : allResults;
  return NextResponse.json({ results, summary: summarize(results) });
}

