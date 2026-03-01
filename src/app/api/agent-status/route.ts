import { NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type AgentPriorityConfig = {
  engines?: {
    priority_order?: string[];
    [engineId: string]: unknown;
  };
  model_routing?: unknown;
  subagent_models?: unknown;
};

function agentPriorityPath(): string {
  return path.join(process.cwd(), 'config', 'agent-priority.json');
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
}

function displayName(engineId: string): string {
  const map: Record<string, string> = {
    coco: 'Coco',
    'claude-code-sonnet': 'Claude Code Sonnet',
    'claude-code-opus': 'Claude Code Opus',
  };
  return map[engineId] || engineId;
}

export async function GET() {
  try {
    const raw = await fs.readFile(agentPriorityPath(), 'utf8');
    const parsed = JSON.parse(raw) as AgentPriorityConfig;

    const engines = asRecord(parsed.engines);
    const priorityOrder = asStringArray(engines.priority_order);

    const agents = priorityOrder.map((id, idx) => {
      const engineCfg = asRecord(engines[id]);
      return {
        id,
        name: displayName(id),
        priority: idx + 1,
        enabled: typeof engineCfg.enabled === 'boolean' ? engineCfg.enabled : true,
        cost: typeof engineCfg.cost === 'string' ? engineCfg.cost : 'unknown',
      };
    });

    return NextResponse.json({
      agents,
      config: {
        engines: parsed.engines || {},
        model_routing: parsed.model_routing || {},
        subagent_models: parsed.subagent_models || {},
      },
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json(
      { error: 'Failed to read agent priority config', message },
      { status: 500 }
    );
  }
}

