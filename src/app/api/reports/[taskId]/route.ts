import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ReportSummary = {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
};

type ReportFile = {
  taskId?: string;
  timestamp?: string;
  summary?: Partial<ReportSummary>;
  items?: Array<{ status?: string }>;
  [k: string]: unknown;
};

function reportsDir(): string {
  return path.join(process.cwd(), 'reports');
}

function sanitizeTaskId(taskId: string): string {
  const trimmed = taskId.trim();
  if (!trimmed) throw new Error('taskId is required');
  // 与 plans 的限制保持一致，避免路径穿越
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) throw new Error('invalid taskId');
  return trimmed;
}

function reportFilePath(taskId: string): string {
  return path.join(reportsDir(), `task-${taskId}-report.json`);
}

function safeNumber(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function normalizeStatus(s: unknown): 'pass' | 'fail' | 'skip' | 'unknown' {
  if (typeof s !== 'string') return 'unknown';
  const v = s.toLowerCase();
  if (v === 'pass' || v === 'passed' || v === 'ok') return 'pass';
  if (v === 'fail' || v === 'failed' || v === 'error') return 'fail';
  if (v === 'skip' || v === 'skipped') return 'skip';
  return 'unknown';
}

function normalizeSummary(report: ReportFile): ReportSummary {
  const items = Array.isArray(report.items) ? report.items : [];

  if (report.summary && typeof report.summary === 'object') {
    const total = safeNumber(report.summary.total);
    const passed = safeNumber(report.summary.passed);
    const failed = safeNumber(report.summary.failed);
    const skipped = safeNumber(report.summary.skipped);
    const normalizedTotal = total || items.length;
    return { total: normalizedTotal, passed, failed, skipped };
  }

  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const it of items) {
    const st = normalizeStatus((it as any)?.status);
    if (st === 'pass') passed += 1;
    else if (st === 'fail') failed += 1;
    else if (st === 'skip') skipped += 1;
  }
  return { total: items.length, passed, failed, skipped };
}

function toIsoTimestamp(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return fallback;
  return new Date(t).toISOString();
}

export async function GET(_req: NextRequest, ctx: { params: { taskId: string } }) {
  let taskId: string;
  try {
    taskId = sanitizeTaskId(String(ctx?.params?.taskId ?? ''));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'invalid_taskId' }, { status: 400 });
  }

  const fp = reportFilePath(taskId);
  try {
    const [raw, st] = await Promise.all([fs.readFile(fp, 'utf8'), fs.stat(fp)]);
    const parsed = JSON.parse(raw) as ReportFile;
    const timestamp = toIsoTimestamp(parsed?.timestamp, st.mtime.toISOString());
    const summary = normalizeSummary(parsed);
    const passRate = summary.total > 0 ? summary.passed / summary.total : 0;

    return NextResponse.json({
      ...parsed,
      taskId: typeof parsed?.taskId === 'string' && parsed.taskId.trim() ? parsed.taskId.trim() : taskId,
      file: path.basename(fp),
      timestamp,
      summary,
      passRate,
    });
  } catch (e: any) {
    if (e?.code === 'ENOENT') return NextResponse.json({ error: 'not_found' }, { status: 404 });
    if (e instanceof SyntaxError) return NextResponse.json({ error: 'invalid_json' }, { status: 500 });
    return NextResponse.json({ error: 'read_failed' }, { status: 500 });
  }
}

