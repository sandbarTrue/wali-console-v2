import fs from 'node:fs';
import path from 'node:path';

import { NextResponse, type NextRequest } from 'next/server';

const TASK_FILE = '/root/.openclaw/workspace/task-queue.json';

interface TaskData {
  id: string;
  title?: string;
  name?: string;
  status?: string;
  state?: string;
  priority?: string;
  source?: string;
  goal?: string;
  description?: string;
  proposal?: string;
  created_at?: string;
  finished_at?: string;
  executions?: unknown[];
  verify_reports?: unknown[];
  verify_result?: unknown;
  [key: string]: unknown;
}

function readTasks(): TaskData[] {
  try {
    if (!fs.existsSync(TASK_FILE)) return [];
    const raw = fs.readFileSync(TASK_FILE, 'utf-8');
    const data = JSON.parse(raw || '{}');
    return Array.isArray(data.tasks) ? data.tasks : [];
  } catch {
    return [];
  }
}

function readProposalContent(proposal: string | undefined): string | null {
  if (!proposal || !proposal.endsWith('.md')) return null;
  // Try multiple base paths
  const bases = [
    '/root/.openclaw/workspace/wali-console',
    '/root/.openclaw/workspace',
  ];
  for (const base of bases) {
    try {
      const fullPath = proposal.startsWith('/') ? proposal : path.join(base, proposal);
      if (fs.existsSync(fullPath)) {
        return fs.readFileSync(fullPath, 'utf-8').substring(0, 10000);
      }
    } catch { /* skip */ }
  }
  return null;
}

const PLANS_DIR = '/root/.openclaw/workspace/wali-console/plans';
const VERIFY_REPORTS_DIR = '/root/.openclaw/workspace/wali-console/verify-reports';

interface PlanTodo {
  id: string;
  task: string;
  type?: string;
  files?: string[];
  dependsOn?: string[];
  status?: string;
}

interface PlanVerifyCheck {
  name: string;
  run: string;
  expect?: string;
}

interface PlanData {
  id: string;
  name?: string;
  description?: string;
  todos?: PlanTodo[];
  verify?: { checks?: PlanVerifyCheck[] };
}

interface ProgressData {
  completedSteps?: string[];
  currentStep?: string;
  nextStep?: string;
}

function readPlanFile(taskId: string): PlanData | null {
  // Try plans/{taskId}.json first, then plans/{taskId}/plan.json
  const candidates = [
    path.join(PLANS_DIR, `${taskId}.json`),
    path.join(PLANS_DIR, taskId, 'plan.json'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf-8'));
      }
    } catch { /* skip */ }
  }
  return null;
}

function readProgressFile(taskId: string): ProgressData | null {
  const p = path.join(PLANS_DIR, taskId, 'progress.json');
  try {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf-8'));
    }
  } catch { /* skip */ }
  return null;
}

function readVerifyReportsDir(taskId: string): unknown[] {
  const reports: unknown[] = [];
  // Check verify-reports/{taskId}.json and verify-reports/{taskId}/
  const singleFile = path.join(VERIFY_REPORTS_DIR, `${taskId}.json`);
  try {
    if (fs.existsSync(singleFile)) {
      reports.push(JSON.parse(fs.readFileSync(singleFile, 'utf-8')));
    }
  } catch { /* skip */ }

  const dir = path.join(VERIFY_REPORTS_DIR, taskId);
  try {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.json')) {
          try {
            reports.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')));
          } catch { /* skip */ }
        }
      }
    }
  } catch { /* skip */ }

  return reports;
}

const REPORTS_DIR = '/root/.openclaw/workspace/wali-console/reports';
const VAULT_DIR = '/root/.openclaw/workspace/wali-console/vault';

function readReportsForTask(taskId: string): unknown[] {
  // Scan reports/ directory for JSON files that match taskId
  const results: unknown[] = [];
  try {
    if (fs.existsSync(REPORTS_DIR) && fs.statSync(REPORTS_DIR).isDirectory()) {
      for (const f of fs.readdirSync(REPORTS_DIR)) {
        if (f.endsWith('.json') && f.includes(taskId)) {
          try {
            results.push(JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, f), 'utf-8')));
          } catch { /* skip */ }
        }
      }
    }
  } catch { /* skip */ }
  return results;
}

function readVaultInfo(taskId: string): Record<string, unknown> | null {
  const criticalPath = path.join(VAULT_DIR, `task-${taskId}`, 'critical.json');
  try {
    if (fs.existsSync(criticalPath)) {
      return JSON.parse(fs.readFileSync(criticalPath, 'utf-8'));
    }
  } catch { /* skip */ }
  return null;
}

function computeWorkflowPhase(task: TaskData, plan: PlanData | null, verifyReports: unknown[]): string {
  if (verifyReports.length > 0) return 'verified';
  if (Array.isArray(task.executions) && task.executions.length > 0) return 'executed';
  if (plan) return 'planned';
  if (task.proposal) return 'proposed';
  return 'created';
}

function enrichTodosWithProgress(plan: PlanData | null, progress: ProgressData | null): PlanTodo[] | null {
  if (!plan?.todos) return null;
  const completed = new Set(progress?.completedSteps || []);
  return plan.todos.map((todo) => ({
    ...todo,
    status: completed.has(todo.id) ? 'done' : (progress?.currentStep === todo.id ? 'in-progress' : 'pending'),
  }));
}

function readFileContent(filePath: string | undefined, maxLen = 10000): string | null {
  if (!filePath || !filePath.endsWith('.md')) return null;
  const bases = [
    '/root/.openclaw/workspace/wali-console',
    '/root/.openclaw/workspace',
  ];
  for (const base of bases) {
    try {
      const fullPath = filePath.startsWith('/') ? filePath : path.join(base, filePath);
      if (fs.existsSync(fullPath)) {
        return fs.readFileSync(fullPath, 'utf-8').substring(0, maxLen);
      }
    } catch { /* skip */ }
  }
  return null;
}

function readVerifyReport(reportPath: string): string | null {
  try {
    const fullPath = reportPath.startsWith('/')
      ? reportPath
      : path.join('/root/.openclaw/workspace', reportPath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath, 'utf-8').substring(0, 5000);
  } catch {
    return null;
  }
}

export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } },
) {
  const taskId = params.id;

  if (!taskId) {
    return NextResponse.json({ error: 'missing_task_id' }, { status: 400 });
  }

  const tasks = readTasks();
  const task = tasks.find((t) => t.id === taskId);

  if (!task) {
    return NextResponse.json({ error: 'task_not_found', taskId }, { status: 404 });
  }

  // 丰富数据 — 读取各阶段文档
  const proposalContent = readProposalContent(task.proposal);
  const solutionContent = readFileContent(task.solution as string | undefined);
  const testcaseContent = readFileContent(task.testcase as string | undefined);
  const cocoPrompt = readFileContent(task.coco_prompt as string | undefined, 20000);
  const plan = readPlanFile(taskId);
  const progress = readProgressFile(taskId);
  const vaultInfo = readVaultInfo(taskId);

  // 聚合执行记录：task-queue.json 中的 + reports/ 目录中的
  let executions: unknown[] = Array.isArray(task.executions) ? [...task.executions] : [];
  const reportExecutions = readReportsForTask(taskId);
  if (reportExecutions.length > 0 && executions.length === 0) {
    executions = reportExecutions;
  }

  // 处理 verify_reports: 优先从 verify-reports/ 目录读取
  let verifyReports: unknown[] = readVerifyReportsDir(taskId);
  if (verifyReports.length === 0 && Array.isArray(task.verify_reports)) {
    for (const r of task.verify_reports) {
      if (typeof r === 'string') {
        const content = readVerifyReport(r);
        verifyReports.push({ path: r, content });
      } else {
        verifyReports.push(r);
      }
    }
  }

  // 计算工作流阶段和子任务状态
  const workflowPhase = computeWorkflowPhase(task, plan, verifyReports);
  const enrichedTodos = enrichTodosWithProgress(plan, progress);

  // 飞书文档链接汇总
  const feishuUrls = {
    proposal: task.proposal_feishu_url || null,
    solution: task.solution_feishu_url || null,
    testcase: task.testcase_feishu_url || null,
    verify: task.verify_feishu_url || null,
    cocoPrompt: task.coco_prompt_feishu_url || null,
  };

  return NextResponse.json({
    ...task,
    title: task.title || task.name,
    status: task.status || task.state,
    proposalContent,
    solutionContent: solutionContent || undefined,
    testcaseContent: testcaseContent || undefined,
    cocoPrompt: cocoPrompt || undefined,
    plan: plan ? { ...plan, todos: enrichedTodos || plan.todos } : undefined,
    progress: progress || undefined,
    executions,
    verifyReports: verifyReports.length > 0 ? verifyReports : task.verify_reports,
    workflowPhase,
    vaultInfo: vaultInfo || undefined,
    feishuUrls,
  });
}
