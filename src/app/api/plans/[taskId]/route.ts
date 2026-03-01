import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type PlanStatus = 'draft' | 'pending_review' | 'approved' | 'executing' | 'completed' | 'failed';
type Complexity = 'high' | 'medium' | 'low';
type StepStatus = 'pending' | 'running' | 'done' | 'failed';
type ChecklistType = 'auto' | 'screenshot' | 'review';
type ChecklistStatus = 'pending' | 'pass' | 'fail' | 'skip';
type Agent = 'coco' | 'claude-code' | 'kola';

const PLAN_STATUSES: PlanStatus[] = ['draft', 'pending_review', 'approved', 'executing', 'completed', 'failed'];
const COMPLEXITIES: Complexity[] = ['high', 'medium', 'low'];
const STEP_STATUSES: StepStatus[] = ['pending', 'running', 'done', 'failed'];
const CHECKLIST_TYPES: ChecklistType[] = ['auto', 'screenshot', 'review'];
const CHECKLIST_STATUSES: ChecklistStatus[] = ['pending', 'pass', 'fail', 'skip'];
const AGENTS: Agent[] = ['coco', 'claude-code', 'kola'];

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  if (typeof value !== 'string') return fallback;
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v) => typeof v === 'string');
}

type PlanStep = {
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

type PlanChecklistItem = {
  id: string;
  description: string;
  type: ChecklistType;
  verify_command: string;
  expected: string;
  status: ChecklistStatus;
  actual: unknown;
  screenshot_path?: string | null;
};

type Plan = {
  taskId: string;
  title: string;
  createdAt: string;
  status: PlanStatus;
  complexity: Complexity;
  steps: PlanStep[];
  checklist: PlanChecklistItem[];
  feedback?: string;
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
    screenshot_path: typeof (c as any).screenshot_path === 'string' ? String((c as any).screenshot_path) : null,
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
    feedback: typeof (p as any).feedback === 'string' ? String((p as any).feedback) : '',
  };
}

function applyStepStatusTimestamps(step: PlanStep, prevStatus?: StepStatus) {
  if (step.status === 'running' && !step.startedAt) step.startedAt = nowIso();
  if ((step.status === 'done' || step.status === 'failed') && !step.completedAt) {
    if (!step.startedAt) step.startedAt = nowIso();
    step.completedAt = nowIso();
  }
  // 如果从 running 回退到 pending，保留 startedAt（避免丢失）
  if (prevStatus && prevStatus !== step.status) {
    // no-op
  }
}

function applyChecklistTimestamps(_item: PlanChecklistItem) {
  // schema 未定义时间字段，这里不新增
}

export async function GET(_req: NextRequest, ctx: { params: { taskId: string } }) {
  await ensurePlansDir();
  let taskId: string;
  try {
    taskId = sanitizeTaskId(String(ctx?.params?.taskId ?? ''));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'invalid_taskId' }, { status: 400 });
  }

  const fp = planFilePath(taskId);
  try {
    const raw = await fs.readFile(fp, 'utf8');
    const parsed = JSON.parse(raw);
    return NextResponse.json(normalizePlan(parsed));
  } catch (e: any) {
    if (e?.code === 'ENOENT') return NextResponse.json({ error: 'not_found' }, { status: 404 });
    if (e instanceof SyntaxError) return NextResponse.json({ error: 'invalid_json' }, { status: 500 });
    return NextResponse.json({ error: 'read_failed' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, ctx: { params: { taskId: string } }) {
  await ensurePlansDir();

  let taskId: string;
  try {
    taskId = sanitizeTaskId(String(ctx?.params?.taskId ?? ''));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'invalid_taskId' }, { status: 400 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }

  const fp = planFilePath(taskId);
  let existing: Plan;
  try {
    const raw = await fs.readFile(fp, 'utf8');
    existing = normalizePlan(JSON.parse(raw));
  } catch (e: any) {
    if (e?.code === 'ENOENT') return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json({ error: 'read_failed' }, { status: 500 });
  }

  // 1) 顶层字段更新
  const next: Plan = { ...existing };
  if (typeof body?.title === 'string') next.title = body.title;
  if (body?.status !== undefined) next.status = pickEnum(body.status, PLAN_STATUSES, next.status);
  if (body?.complexity !== undefined) next.complexity = pickEnum(body.complexity, COMPLEXITIES, next.complexity);
  if (typeof body?.feedback === 'string') (next as any).feedback = body.feedback;

  // 允许两种更新方式：
  // - steps/checklist 为数组：默认按 id 做“合并更新”（缺失则新增）
  // - stepsReplace/checklistReplace=true：整段替换
  if (Array.isArray(body?.steps) && body?.stepsReplace === true) {
    for (const s of body.steps) {
      if (!s || typeof s !== 'object') return NextResponse.json({ error: 'step_id_required' }, { status: 400 });
      const stepId = typeof (s as any).id === 'string' ? (s as any).id : '';
      if (!stepId) return NextResponse.json({ error: 'step_id_required' }, { status: 400 });
    }
    next.steps = body.steps.map((s: any) => {
      const merged = normalizeStep(s);
      applyStepStatusTimestamps(merged, undefined);
      return merged;
    });
  } else if (Array.isArray(body?.steps)) {
    for (const s of body.steps) {
      if (!s || typeof s !== 'object') continue;
      const stepId = typeof (s as any).id === 'string' ? (s as any).id : '';
      if (!stepId) return NextResponse.json({ error: 'step_id_required' }, { status: 400 });
      const idx = next.steps.findIndex((x) => x.id === stepId);
      if (idx >= 0) {
        const prev = next.steps[idx];
        const merged = normalizeStep({ ...prev, ...(s as any), id: stepId });
        applyStepStatusTimestamps(merged, prev.status);
        next.steps[idx] = merged;
      } else {
        const merged = normalizeStep({ ...(s as any), id: stepId });
        applyStepStatusTimestamps(merged, undefined);
        next.steps.push(merged);
      }
    }
  }

  if (Array.isArray(body?.checklist) && body?.checklistReplace === true) {
    for (const c of body.checklist) {
      if (!c || typeof c !== 'object') return NextResponse.json({ error: 'checklist_id_required' }, { status: 400 });
      const cid = typeof (c as any).id === 'string' ? (c as any).id : '';
      if (!cid) return NextResponse.json({ error: 'checklist_id_required' }, { status: 400 });
    }
    next.checklist = body.checklist.map((c: any) => normalizeChecklistItem(c));
  } else if (Array.isArray(body?.checklist)) {
    for (const c of body.checklist) {
      if (!c || typeof c !== 'object') continue;
      const cid = typeof (c as any).id === 'string' ? (c as any).id : '';
      if (!cid) return NextResponse.json({ error: 'checklist_id_required' }, { status: 400 });
      const idx = next.checklist.findIndex((x) => x.id === cid);
      if (idx >= 0) {
        const prev = next.checklist[idx];
        next.checklist[idx] = normalizeChecklistItem({ ...prev, ...(c as any), id: cid });
      } else {
        next.checklist.push(normalizeChecklistItem({ ...(c as any), id: cid }));
      }
    }
  }

  // 2) 单步更新（常见：写入 result、切 status）
  if (body?.updateStep && typeof body.updateStep === 'object') {
    const stepId = String(body.updateStep.id ?? '');
    const idx = next.steps.findIndex((s) => s.id === stepId);
    if (idx >= 0) {
      const prev = next.steps[idx];
      const merged = normalizeStep({ ...prev, ...body.updateStep, id: stepId });
      applyStepStatusTimestamps(merged, prev.status);
      next.steps[idx] = merged;
    } else if (stepId) {
      const merged = normalizeStep({ ...body.updateStep, id: stepId });
      applyStepStatusTimestamps(merged, undefined);
      next.steps.push(merged);
    }
  }

  // 3) checklist item 更新
  if (body?.updateChecklist && typeof body.updateChecklist === 'object') {
    const cid = String(body.updateChecklist.id ?? '');
    const idx = next.checklist.findIndex((c) => c.id === cid);
    if (idx >= 0) {
      const prev = next.checklist[idx];
      const merged = normalizeChecklistItem({ ...prev, ...body.updateChecklist, id: cid });
      applyChecklistTimestamps(merged);
      next.checklist[idx] = merged;
    } else if (cid) {
      const merged = normalizeChecklistItem({ ...body.updateChecklist, id: cid });
      applyChecklistTimestamps(merged);
      next.checklist.push(merged);
    }
  }

  // 强制 taskId 不能被覆盖
  next.taskId = existing.taskId;

  await fs.writeFile(fp, JSON.stringify(next, null, 2), 'utf8');
  return NextResponse.json(next);
}
