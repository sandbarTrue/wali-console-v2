import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type PlanStatus = 'draft' | 'pending_review' | 'approved' | 'executing' | 'completed' | 'failed';
type Complexity = 'high' | 'medium' | 'low';
type StepStatus = 'pending' | 'running' | 'done' | 'failed';
type ChecklistType = 'auto' | 'screenshot' | 'review';
type ChecklistStatus = 'pending' | 'pass' | 'fail';
type Agent = 'coco' | 'claude-code' | 'kola';

const PLAN_STATUSES: PlanStatus[] = ['draft', 'pending_review', 'approved', 'executing', 'completed', 'failed'];
const COMPLEXITIES: Complexity[] = ['high', 'medium', 'low'];
const STEP_STATUSES: StepStatus[] = ['pending', 'running', 'done', 'failed'];
const CHECKLIST_TYPES: ChecklistType[] = ['auto', 'screenshot', 'review'];
const CHECKLIST_STATUSES: ChecklistStatus[] = ['pending', 'pass', 'fail'];
const AGENTS: Agent[] = ['coco', 'claude-code', 'kola'];

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  if (typeof value !== 'string') return fallback;
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v) => typeof v === 'string');
}

export type PlanStep = {
  id: string;
  title: string;
  description: string;
  agent: Agent;
  model: string;
  status: StepStatus;
  deps: string[];
  startedAt: string | null;
  completedAt: string | null;
  result: unknown;
};

export type PlanChecklistItem = {
  id: string;
  description: string;
  type: ChecklistType;
  verify_command: string;
  expected: string;
  status: ChecklistStatus;
  actual: unknown;
};

export type Plan = {
  taskId: string;
  title: string;
  createdAt: string;
  status: PlanStatus;
  complexity: Complexity;
  steps: PlanStep[];
  checklist: PlanChecklistItem[];
};

type ChecklistTemplateItem = {
  id: string;
  description: string;
  type: ChecklistType;
  verify_command?: string;
  expected: string;
};

function plansDir(): string {
  return path.join(process.cwd(), 'plans');
}

async function ensurePlansDir() {
  await fs.mkdir(plansDir(), { recursive: true });
}

function sanitizeTaskId(taskId: string): string {
  const trimmed = taskId.trim();
  if (!trimmed) throw new Error('taskId is required');
  // 防止路径穿越，只允许常见安全字符
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) throw new Error('invalid taskId');
  return trimmed;
}

function planFilePath(taskId: string): string {
  return path.join(plansDir(), `${taskId}.json`);
}

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeStep(s: Partial<PlanStep> & { id: string }): PlanStep {
  return {
    id: s.id,
    title: typeof s.title === 'string' ? s.title : '',
    description: typeof s.description === 'string' ? s.description : '',
    agent: pickEnum(s.agent, AGENTS, 'coco'),
    model: typeof s.model === 'string' ? s.model : '',
    status: pickEnum(s.status, STEP_STATUSES, 'pending'),
    deps: asStringArray(s.deps),
    startedAt: typeof s.startedAt === 'string' || s.startedAt === null ? s.startedAt : null,
    completedAt: typeof s.completedAt === 'string' || s.completedAt === null ? s.completedAt : null,
    result: s.result === undefined ? null : s.result,
  };
}

function normalizeChecklistItem(c: Partial<PlanChecklistItem> & { id: string }): PlanChecklistItem {
  return {
    id: c.id,
    description: typeof c.description === 'string' ? c.description : '',
    type: pickEnum(c.type, CHECKLIST_TYPES, 'review'),
    verify_command: typeof c.verify_command === 'string' ? c.verify_command : '',
    expected: typeof c.expected === 'string' ? c.expected : '',
    status: pickEnum(c.status, CHECKLIST_STATUSES, 'pending'),
    actual: c.actual === undefined ? null : c.actual,
  };
}

function normalizePlan(p: Partial<Plan> & { taskId: string }): Plan {
  return {
    taskId: p.taskId,
    title: typeof p.title === 'string' ? p.title : '',
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : nowIso(),
    status: pickEnum(p.status, PLAN_STATUSES, 'draft'),
    complexity: pickEnum(p.complexity, COMPLEXITIES, 'medium'),
    steps: Array.isArray(p.steps) ? p.steps.map((s) => normalizeStep(s as any)) : [],
    checklist: Array.isArray(p.checklist)
      ? p.checklist.map((c) => normalizeChecklistItem(c as any))
      : [],
  };
}

async function readChecklistTemplates(): Promise<Record<string, ChecklistTemplateItem[]>> {
  const fp = path.join(process.cwd(), 'config', 'checklist-templates.json');
  const raw = await fs.readFile(fp, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') return {};
  return parsed as Record<string, ChecklistTemplateItem[]>;
}

function buildChecklistFromTemplate(items: ChecklistTemplateItem[]): PlanChecklistItem[] {
  return (items ?? []).map((it) =>
    normalizeChecklistItem({
      id: it.id,
      description: it.description,
      type: it.type,
      verify_command: it.verify_command ?? '',
      expected: it.expected,
      status: 'pending',
      actual: null,
    })
  );
}

async function safeReadPlanFile(filePath: string) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return { ok: true as const, raw };
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { ok: false as const, status: 404 as const, error: 'not_found' };
    return { ok: false as const, status: 500 as const, error: 'read_failed' };
  }
}

export async function GET() {
  await ensurePlansDir();
  const files = await fs.readdir(plansDir());
  const jsonFiles = files.filter((f) => f.endsWith('.json'));

  const results = await Promise.all(
    jsonFiles.map(async (file) => {
      const fp = path.join(plansDir(), file);
      const res = await safeReadPlanFile(fp);
      if (!res.ok) return null;
      try {
        const parsed = JSON.parse(res.raw);
        if (!parsed?.taskId) return null;
        return normalizePlan(parsed);
      } catch {
        return null;
      }
    })
  );

  return NextResponse.json(results.filter(Boolean));
}

export async function POST(req: NextRequest) {
  await ensurePlansDir();

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  let taskId: string;
  try {
    taskId = sanitizeTaskId(String(body?.taskId ?? ''));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'invalid_taskId' }, { status: 400 });
  }

  const fp = planFilePath(taskId);
  try {
    await fs.access(fp);
    return NextResponse.json({ error: 'plan_already_exists' }, { status: 409 });
  } catch {
    // ok
  }

  let checklist: PlanChecklistItem[] = [];
  const taskType = typeof body?.taskType === 'string' ? body.taskType : '';
  if (taskType) {
    try {
      const templates = await readChecklistTemplates();
      if (Array.isArray(templates[taskType])) checklist = buildChecklistFromTemplate(templates[taskType]);
    } catch {
      // template 文件缺失/格式错误时，降级为空
      checklist = [];
    }
  }

  const plan = normalizePlan({
    taskId,
    title: typeof body?.title === 'string' ? body.title : '',
    createdAt: nowIso(),
    status: body?.status,
    complexity: body?.complexity,
    steps: Array.isArray(body?.steps) ? body.steps : [],
    checklist: Array.isArray(body?.checklist) ? body.checklist : checklist,
  });

  await fs.writeFile(fp, JSON.stringify(plan, null, 2), 'utf8');
  return NextResponse.json(plan, { status: 201 });
}
