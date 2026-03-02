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
  try {
    const fullPath = proposal.startsWith('/')
      ? proposal
      : path.join('/root/.openclaw/workspace', proposal);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath, 'utf-8').substring(0, 10000);
  } catch {
    return null;
  }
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

  // 丰富数据
  const proposalContent = readProposalContent(task.proposal);

  // 处理 verify_reports
  const verifyReports: unknown[] = [];
  if (Array.isArray(task.verify_reports)) {
    for (const r of task.verify_reports) {
      if (typeof r === 'string') {
        const content = readVerifyReport(r);
        verifyReports.push({ path: r, content });
      } else {
        verifyReports.push(r);
      }
    }
  }

  return NextResponse.json({
    ...task,
    title: task.title || task.name,
    status: task.status || task.state,
    proposalContent,
    verifyReports: verifyReports.length > 0 ? verifyReports : task.verify_reports,
  });
}
