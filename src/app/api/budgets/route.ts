import { NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BudgetRecord, BudgetSummary, BudgetTask } from '@/types';

type BudgetsResponse = {
  tasks: BudgetTask[];
  summary: BudgetSummary;
};

type RawBudgetRecord = {
  timestamp?: unknown;
  model?: unknown;
  tokens?: unknown;
  step?: unknown;
};

type RawBudgetTask = {
  taskId?: unknown;
  records?: unknown;
  total?: unknown;
  budget?: unknown;
  remaining?: unknown;
  status?: unknown;
  fallback_model?: unknown;
  updated_at?: unknown;
  model?: unknown;
};

type RawBudgetsFile = {
  tasks?: unknown;
  defaults?: unknown;
};

function emptyPayload(): BudgetsResponse {
  return {
    tasks: [],
    summary: {
      totalBudget: 0,
      totalUsed: 0,
      totalRemaining: 0,
      modelBreakdown: {},
    },
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseRecord(v: unknown): BudgetRecord | null {
  if (!isObject(v)) return null;
  const r = v as RawBudgetRecord;
  if (typeof r.timestamp !== 'string' || typeof r.model !== 'string') return null;
  const tokens = toNumber(r.tokens);
  if (tokens === null) return null;
  const step = typeof r.step === 'string' ? r.step : undefined;
  return { timestamp: r.timestamp, model: r.model, tokens, step };
}

function deriveStatus(used: number, budget: number): BudgetTask['status'] {
  if (budget <= 0) return 'ok';
  const ratio = used / budget;
  if (ratio >= 1) return 'exceeded';
  if (ratio >= 0.8) return 'warning';
  return 'ok';
}

function dominantModel(records: BudgetRecord[], fallback: string): string {
  if (records.length === 0) return fallback;
  const byModel: Record<string, number> = {};
  for (const r of records) {
    byModel[r.model] = (byModel[r.model] ?? 0) + r.tokens;
  }
  let best = fallback;
  let bestVal = -1;
  for (const [m, v] of Object.entries(byModel)) {
    if (v > bestVal) {
      best = m;
      bestVal = v;
    }
  }
  return best;
}

export async function GET() {
  const filePath = path.join(process.cwd(), 'config', 'budgets.json');

  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsedUnknown: unknown = JSON.parse(raw);
    if (!isObject(parsedUnknown)) {
      return NextResponse.json(emptyPayload(), { status: 200 });
    }

    const parsed = parsedUnknown as RawBudgetsFile;
    const tasksObj = isObject(parsed.tasks) ? (parsed.tasks as Record<string, unknown>) : {};

    const tasks: BudgetTask[] = [];
    const modelBreakdown: Record<string, number> = {};
    let totalBudget = 0;
    let totalUsed = 0;

    for (const [key, v] of Object.entries(tasksObj)) {
      if (!isObject(v)) continue;
      const t = v as RawBudgetTask;
      const taskId = typeof t.taskId === 'string' ? t.taskId : key;

      const budget = toNumber(t.budget) ?? 0;
      const fallback = typeof t.fallback_model === 'string' ? t.fallback_model : 'unknown';

      const rawRecords = Array.isArray(t.records) ? t.records : [];
      const records: BudgetRecord[] = [];
      for (const rr of rawRecords) {
        const pr = parseRecord(rr);
        if (pr) records.push(pr);
      }

      const usedFromRecords = records.reduce((s, r) => s + r.tokens, 0);
      const usedFromTotal = toNumber(t.total);
      const used = usedFromRecords > 0 ? usedFromRecords : (usedFromTotal ?? 0);
      const remaining = budget - used;
      const status = deriveStatus(used, budget);
      const model = dominantModel(records, typeof t.model === 'string' ? t.model : fallback);

      for (const r of records) {
        modelBreakdown[r.model] = (modelBreakdown[r.model] ?? 0) + r.tokens;
      }
      totalBudget += budget;
      totalUsed += used;

      tasks.push({
        taskId,
        budget,
        used,
        remaining,
        status,
        model,
        records,
      });
    }

    tasks.sort((a, b) => b.used - a.used);

    const resp: BudgetsResponse = {
      tasks,
      summary: {
        totalBudget,
        totalUsed,
        totalRemaining: totalBudget - totalUsed,
        modelBreakdown,
      },
    };

    return NextResponse.json(resp, { status: 200 });
  } catch (err: unknown) {
    const code = isObject(err) && typeof err.code === 'string' ? err.code : null;
    const status = code === 'ENOENT' ? 200 : 500;
    return NextResponse.json(emptyPayload(), { status });
  }
}

