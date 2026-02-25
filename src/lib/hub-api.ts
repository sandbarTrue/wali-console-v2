/**
 * Console Hub API Client
 * 
 * Reads data from the Hub server (Spaceship) instead of direct Gateway WS.
 * Used when the console is accessed remotely (cross-machine).
 * 
 * Hub API endpoints (via PHP proxy):
 * - GET /hub/api.php/health          - Server health + instance count
 * - GET /hub/api.php/instances       - List all registered instances
 * - GET /hub/api.php/snapshot/{id}   - Latest snapshot for an instance
 * - GET /hub/api.php/tasks/{id}      - Task updates for an instance
 * - GET /hub/api.php/logs/{id}       - Recent logs for an instance
 * - POST /hub/api.php/command        - Send command to an instance
 * - GET /hub/api.php/command/{cmdId} - Check command result
 */

const HUB_BASE = 'https://junaitools.com/hub/api.php';
const HUB_TOKEN = 'hub-auth-token-2026';

export interface HubInstance {
  id: string;
  name: string;
  last_heartbeat: string;
  status: string;
  online: boolean;
  meta: Record<string, unknown>;
}

export interface HubSnapshot {
  sessions: {
    total: number;
    today: number;
    active: number;
    byKind: Record<string, number>;
    recent: Array<{
      key: string;
      kind: string;
      label: string;
      lastActiveMin: number;
      model: string;
    }>;
  };
  models: {
    list: Array<{
      id: string;
      name: string;
      provider: string;
    }>;
  };
  usage: {
    totalCost: number;
    periodDays: number;
    byModel: Record<string, {
      calls: number;
      inputTokens: number;
      outputTokens: number;
      cost: number;
    }>;
    today: {
      calls: number;
      cost: number;
    };
  };
  cron: {
    jobs: Array<{
      id: string;
      name: string;
      schedule: unknown;
      enabled: boolean;
      lastRun: string | null;
      nextRun: string | null;
    }>;
  };
  cronStatus: {
    enabled: boolean;
    jobCount: number;
    runningCount: number;
    nextRun: string | null;
  };
  skillsStatus: {
    bundled: string[];
    workspace: string[];
    total: number;
  };
  channelsStatus: Record<string, unknown>;
  tasks: unknown;
  memory: unknown;
}

export interface HubCommand {
  id: number;
  instanceId: string;
  command: string;
  params: Record<string, unknown>;
  status: 'pending' | 'delivered' | 'completed' | 'failed' | 'timeout';
  result?: unknown;
  createdAt: string;
  completedAt?: string;
}

async function hubFetch<T>(path: string, options?: RequestInit & { timeoutMs?: number }): Promise<T> {
  const url = `${HUB_BASE}${path}`;
  const timeout = options?.timeoutMs || 15000;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${HUB_TOKEN}`,
      ...(options?.headers || {}),
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) {
    throw new Error(`Hub API error: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

export async function getHubHealth(): Promise<{ status: string; time: string; instances: number }> {
  return hubFetch('/health');
}

export async function getHubInstances(): Promise<HubInstance[]> {
  return hubFetch('/instances');
}

export async function getHubSnapshot(instanceId: string): Promise<HubSnapshot | null> {
  // Try static JSON file first (fast, bypasses PHP proxy + MySQL)
  try {
    const staticUrl = `https://junaitools.com/hub/snapshot-${instanceId}.json?t=${Date.now()}`;
    const res = await fetch(staticUrl, {
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const raw = await res.json();
      if (raw.data) {
        return typeof raw.data === 'string' ? JSON.parse(raw.data) : raw.data;
      }
    }
  } catch {
    // Fall through to PHP proxy
  }
  // Fallback: PHP proxy → Node.js → MySQL
  try {
    const raw = await hubFetch<{ data: string; created_at: string }>(`/snapshot/${instanceId}`, { timeoutMs: 30000 });
    if (raw.data) {
      return typeof raw.data === 'string' ? JSON.parse(raw.data) : raw.data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getHubTasks(instanceId: string, limit = 20): Promise<unknown[]> {
  try {
    return hubFetch(`/tasks/${instanceId}?limit=${limit}`);
  } catch {
    return [];
  }
}

export async function getHubLogs(instanceId: string, limit = 50): Promise<unknown[]> {
  try {
    return hubFetch(`/logs/${instanceId}?limit=${limit}`);
  } catch {
    return [];
  }
}

export async function sendHubCommand(
  instanceId: string,
  command: string,
  params: Record<string, unknown> = {}
): Promise<HubCommand> {
  return hubFetch('/command', {
    method: 'POST',
    body: JSON.stringify({ instanceId, command, params }),
  });
}

export async function getCommandResult(commandId: number): Promise<HubCommand> {
  return hubFetch(`/command/${commandId}`);
}

/**
 * Transform Hub snapshot data into the format expected by the dashboard
 * (compatible with StatsData from api.ts)
 */
export function transformSnapshotToStats(snapshot: HubSnapshot): {
  sessions: { total: number; today: number; active: number; recent: unknown[] };
  usage: { totalCost: number; byModel: Record<string, unknown>; today: { calls: number; cost: number } };
  cron: { jobs: unknown[]; status: unknown };
  skills: { bundled: string[]; workspace: string[]; total: number };
  channels: Record<string, unknown>;
  models: { list: unknown[] };
} {
  return {
    sessions: snapshot.sessions || { total: 0, today: 0, active: 0, recent: [] },
    usage: snapshot.usage || { totalCost: 0, byModel: {}, today: { calls: 0, cost: 0 } },
    cron: {
      jobs: snapshot.cron?.jobs || [],
      status: snapshot.cronStatus || {},
    },
    skills: snapshot.skillsStatus || { bundled: [], workspace: [], total: 0 },
    channels: snapshot.channelsStatus || {},
    models: snapshot.models || { list: [] },
  };
}
