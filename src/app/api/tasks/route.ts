import fs from 'node:fs';
import path from 'node:path';

import { NextResponse } from 'next/server';

const TASK_FILE = '/root/.openclaw/workspace/task-queue.json';

function readTasks() {
  try {
    if (!fs.existsSync(TASK_FILE)) return [];
    const raw = fs.readFileSync(TASK_FILE, 'utf-8');
    const data = JSON.parse(raw || '{}');
    return Array.isArray(data.tasks) ? data.tasks : [];
  } catch {
    return [];
  }
}

export async function GET() {
  // HTTP API fallback: 当 Hub WebSocket 不可用时，前端可以直接调这个 API
  const tasks = readTasks();
  return NextResponse.json(tasks);
}
