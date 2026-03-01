import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ReportStatus = 'pass' | 'fail' | 'skip' | string;

type ReportItem = {
  id?: string;
  description?: string;
  type?: string;
  verify_command?: string;
  expected?: string;
  actual?: unknown;
  status?: ReportStatus;
};

type ReportSummary = {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
};

type ReportFile = {
  taskId?: string;
  taskName?: string;
  title?: string;
  timestamp?: string;
  summary?: Partial<ReportSummary>;
  items?: ReportItem[];
};

function reportsDir(): string {
  return path.join(process.cwd(), 'reports');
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

  // 优先使用 report.summary，其次从 items 计算
  if (report.summary && typeof report.summary === 'object') {
    const total = safeNumber(report.summary.total);
    const passed = safeNumber(report.summary.passed);
    const failed = safeNumber(report.summary.failed);
    const skipped = safeNumber(report.summary.skipped);
    const normalizedTotal = total || items.length;
    return {
      total: normalizedTotal,
      passed,
      failed,
      skipped,
    };
  }

  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const it of items) {
    const st = normalizeStatus(it?.status);
    if (st === 'pass') passed += 1;
    else if (st === 'fail') failed += 1;
    else if (st === 'skip') skipped += 1;
  }
  return { total: items.length, passed, failed, skipped };
}

function tryParseJson(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseTaskIdFromFilename(file: string): string | null {
  const m = /^task-(.+)-report\.json$/i.exec(file);
  return m?.[1] ? String(m[1]) : null;
}

function toIsoTimestamp(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return fallback;
  return new Date(t).toISOString();
}

export async function GET(_req: NextRequest) {
  const dir = reportsDir();
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch (e: any) {
    if (e?.code === 'ENOENT') return NextResponse.json({ reports: [] });
    return NextResponse.json({ error: 'read_reports_dir_failed' }, { status: 500 });
  }

  const reportFiles = files.filter((f) => /^task-.+-report\.json$/i.test(f));

  const entries = await Promise.all(
    reportFiles.map(async (file) => {
      const fp = path.join(dir, file);
      const taskIdFromName = parseTaskIdFromFilename(file);
      try {
        const [raw, st] = await Promise.all([fs.readFile(fp, 'utf8'), fs.stat(fp)]);
        const parsed = tryParseJson(raw) as ReportFile | null;
        const fallbackTs = st.mtime.toISOString();
        const timestamp = toIsoTimestamp(parsed?.timestamp, fallbackTs);

        const taskId =
          (typeof parsed?.taskId === 'string' && parsed.taskId.trim())
            ? parsed.taskId.trim()
            : (taskIdFromName || 'unknown');

        const summary = parsed ? normalizeSummary(parsed) : { total: 0, passed: 0, failed: 0, skipped: 0 };
        const passRate = summary.total > 0 ? summary.passed / summary.total : 0;
        const taskName =
          (typeof parsed?.taskName === 'string' && parsed.taskName.trim())
            ? parsed.taskName.trim()
            : ((typeof parsed?.title === 'string' && parsed.title.trim()) ? parsed.title.trim() : taskId);

        return {
          taskId,
          taskName,
          file,
          timestamp,
          summary,
          passRate,
        };
      } catch {
        // 单个文件失败不影响整体列表
        return null;
      }
    })
  );

  const reports = entries
    .filter(Boolean)
    .sort((a: any, b: any) => {
      const ta = a?.timestamp ? new Date(a.timestamp).getTime() : 0;
      const tb = b?.timestamp ? new Date(b.timestamp).getTime() : 0;
      return tb - ta;
    });

  return NextResponse.json({ reports });
}

