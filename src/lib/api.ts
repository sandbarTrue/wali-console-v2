const REMOTE_API = 'https://junaitools.com/wali-api';
const LOCAL_API = 'http://10.37.120.38:3848';
// Detect best API: local (LAN) is ~100ms, remote (Spaceship US) is ~5-12s
let API_BASE = REMOTE_API;
let _localApiChecked = false;
async function detectApi(): Promise<string> {
  if (_localApiChecked) return API_BASE;
  _localApiChecked = true;
  try {
    const res = await fetch(`${LOCAL_API}/health`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) { API_BASE = LOCAL_API; return LOCAL_API; }
  } catch { /* local unreachable */ }
  return REMOTE_API;
}

export interface ZhipuQuotaData {
  level: string;
  limits: Array<{
    type: string;
    unit: number;
    number: number;
    usage?: number;
    currentValue?: number;
    remaining?: number;
    percentage: number;
    nextResetTime?: number;
    usageDetails?: Array<{ modelCode: string; usage: number }>;
  }>;
  subscription: {
    productName: string;
    status: string;
    actualPrice: number;
    billingCycle: string;
    valid: string;
    nextRenewTime: string;
    autoRenew: number;
  } | null;
}

export interface ClaudeQuotaData {
  plan: string;
  usage_percent: number;
  reset_time: string;
}

export interface ClaudeMaxData {
  plan: string;
  price: string;
  window_hours: number;
  window_usage: {
    calls: number;
    input_tokens: number;
    output_tokens: number;
    cost: number;
  };
  total_cost: number;
}

export interface SessionsData {
  total: number;
  today: number;
}

export interface WaliQueueItem {
  task: string;
  executor?: string;
  planned?: string;
}

// ========== L3 Step (步骤) ==========
export interface ExecutionStep {
  name: string;
  state: 'pending' | 'running' | 'completed' | 'failed';
  status: 'pending' | 'running' | 'success';
  files?: string[];
}

// ========== L2 Execution (执行记录) ==========
export interface ExecutionDetail {
  id: string;
  name: string;
  executor: string;
  executor_icon: string;
  model: string | null;
  state: 'pending' | 'running' | 'completed' | 'failed' | 'done' | 'verified';
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  started_at: string | null;
  finished_at: string | null;
  duration_ms?: number | null;
  cost_usd?: number | null;
  retry_of?: string | null;
  retry_count: number;
  error?: string | null;
  verify_result?: {
    passed: number;
    total: number;
    report?: string;
  } | null;
  steps: ExecutionStep[];
}

// ========== L1 Task (业务任务) ==========
export interface BusinessTask {
  id: string;
  title: string;
  status: string; // active | done | blocked | paused | cancelled | proposed | pending_approval | verifying | verify_failed | verified
  source: string;
  goal: string;
  executions: string[]; // execution ids
  executionDetails: ExecutionDetail[]; // L2 details
  proposal?: string;
  verify_reports?: VerifyReport[]; // 验收报告列表
  verify_report?: string | null;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface WaliTasksData {
  total: number;
  completed: number;
  active: number;
  tasks: BusinessTask[];
}

export interface WaliExecution {
  id: string;
  type: 'openspec' | 'direct';
  model: string;
  status: 'success' | 'failed' | 'running';
  cost: number;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
  task_title: string;
  task_id?: string | null;
  matched_task?: string | null;
  proposal?: string;
  tasks?: string[];
  fail_reason?: string | null;
}

export interface WaliStatusData {
  currentTask: string;
  status: 'working' | 'investigating' | 'idle' | 'deploying' | 'blocked';
  startedAt: string;
  executor?: string;
  queue: Array<string | WaliQueueItem>;
  lastUpdate: string;
  recentActions: Array<{ time: string; action: string; executor?: string; tokens?: string }>;
  tasks?: WaliTasksData;
  executions?: WaliExecution[];
  verify_reports?: VerifyReport[];
}

export interface VerifyReport {
  file: string;
  task_id: string | null;
  exec_id: string | null;
  created_at: string;
  result: 'PASS' | 'FAIL' | 'UNKNOWN';
  content: string;
}

export interface ActiveTask {
  name: string;
  status: 'running' | 'stale' | 'completed';
  age_minutes: number;
  last_output_minutes: number;
  stale: boolean;
}

export interface StatsData {
  generated_at: string;
  models: Record<string, ModelStats>;
  brain_status: BrainStatusData | null;
  claude_code: ClaudeCodeData;
  zhipu_quota: ZhipuQuotaData | null;
  claude_quota: ClaudeQuotaData | null;
  claude_max: ClaudeMaxData | null;
  sessions: SessionsData | null;
  wali_status?: WaliStatusData | null;
  active_tasks?: ActiveTask[];
  live_sessions?: LiveSession[];
  task_progress?: TaskProgress;
  openspec_history?: OpenSpecHistory[];
  verify_reports?: VerifyReport[];
}

export interface OpenSpecHistory {
  change: string;
  completed: number;
  total: number;
  duration?: string;
  cost?: string;
  status: 'success' | 'failed' | 'in_progress';
  tasks?: OpenSpecTask[];
}

export interface OpenSpecTask {
  title: string;
  done: boolean;
}

export interface LiveSession {
  id: string;
  kind: 'main' | 'group' | 'subagent';
  label: string;
  model?: string;
  executor?: string;
  lastActiveMinutes: number;
  lastAction?: string;
  tokens?: number;
  status: 'active' | 'recent' | 'idle';
}

export interface TaskProgress {
  total: number;
  completed: number;
  percentage: number;
  phases: TaskPhase[];
}

export interface TaskPhase {
  name: string;
  tasks: number;
  done: number;
}

export interface ModelStats {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens?: number;
  cost: number;
  today: TimePeriodStats;
  week: TimePeriodStats;
  month: TimePeriodStats;
}

export interface TimePeriodStats {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cost?: number;
}

export interface BrainStatusData {
  currentBrain: string;
  primaryRateLimitedAt: string | null;
  backupRateLimitedAt: string | null;
  lastSwitchTime: string;
  requestCount: { primary: number; backup: number };
  errorCount: { primary: number; backup: number };
  cooldownMs: number;
}

export interface ClaudeCodeData {
  sessions: Array<{
    id: string;
    cwd: string;
    started: string;
    ended: string | null;
    tools: number;
    failures: number;
  }>;
  tool_usage: Record<string, number>;
  total_events: number;
}

const CACHE_KEY = 'wali-stats-cache';
const CACHE_TS_KEY = 'wali-stats-ts';
const SYNC_INTERVAL = 30000; // 30s

/** Read cached data from localStorage */
function getCachedStats(): StatsData | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Save data to localStorage */
function setCachedStats(data: StatsData): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
    localStorage.setItem(CACHE_TS_KEY, String(Date.now()));
  } catch {
    // quota exceeded — clear old data
    try { localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
  }
}

/** Get cached timestamp */
function getCacheAge(): number {
  if (typeof window === 'undefined') return Infinity;
  const ts = localStorage.getItem(CACHE_TS_KEY);
  return ts ? Date.now() - Number(ts) : Infinity;
}

/**
 * Fetch stats with localStorage caching.
 * - Returns cached data immediately if available and fresh (<30s)
 * - Always fetches in background and updates cache
 * - Returns null only if both cache and network fail
 */
export async function fetchStats(): Promise<StatsData | null> {
  const cached = getCachedStats();
  const cacheAge = getCacheAge();

  // If cache is fresh enough, return it directly
  if (cached && cacheAge < SYNC_INTERVAL) {
    return cached;
  }

  const api = await detectApi();
  const isLocal = api === LOCAL_API;

  // Try network fetch
  try {
    const cacheBust = `?t=${Date.now()}`;
    const url = isLocal ? `${api}/stats${cacheBust}` : `${api}/stats.json${cacheBust}`;
    const res = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(isLocal ? 5000 : 15000),
    });
    if (!res.ok) throw new Error('Failed to fetch');
    const data: StatsData = await res.json();
    setCachedStats(data);
    return data;
  } catch {
    // Network failed — return stale cache if available
    return cached;
  }
}

/**
 * Fetch tasks-only data (much smaller payload, ~50KB vs 135KB).
 * Used by tasks page for fast initial load.
 */
export async function fetchTasksOnly(): Promise<StatsData | null> {
  const cached = getCachedStats();
  const cacheAge = getCacheAge();

  // If cache is fresh enough, return it directly
  if (cached && cacheAge < SYNC_INTERVAL) {
    return cached;
  }

  const api = await detectApi();
  const isLocal = api === LOCAL_API;

  // Try tasks endpoint first (small, fast)
  try {
    const cacheBust = `?t=${Date.now()}`;
    const url = isLocal ? `${api}/tasks${cacheBust}` : `${api}/tasks.json${cacheBust}`;
    const res = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(isLocal ? 3000 : 10000),
    });
    if (res.ok) {
      const partial = await res.json();
      const data: StatsData = {
        ...(cached || {} as StatsData),
        generated_at: partial.generated_at,
        wali_status: partial.wali_status,
      };
      setCachedStats(data);
      return data;
    }
  } catch {
    // Fall through to full stats
  }

  // Fallback to full stats
  return fetchStats();
}

/**
 * Start background sync: fetches stats.json every 30s and calls onUpdate.
 * Returns cleanup function.
 */
export function startBackgroundSync(onUpdate: (data: StatsData) => void): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;

  const sync = async () => {
    try {
      const api = await detectApi();
      const isLocal = api === LOCAL_API;
      const cacheBust = `?t=${Date.now()}`;
      const url = isLocal ? `${api}/tasks${cacheBust}` : `${api}/tasks.json${cacheBust}`;
      const res = await fetch(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(isLocal ? 3000 : 10000),
      });
      if (!res.ok) return;
      const partial = await res.json();
      const cached = getCachedStats();
      const data: StatsData = {
        ...(cached || {} as StatsData),
        generated_at: partial.generated_at,
        wali_status: partial.wali_status,
      };
      setCachedStats(data);
      onUpdate(data);
    } catch {
      // Silently fail — will retry next interval
    }
  };

  timer = setInterval(sync, SYNC_INTERVAL);
  return () => { if (timer) clearInterval(timer); };
}

/**
 * SSE 实时连接
 * 优先使用 SSE 推送，失败时降级到轮询
 */
export function connectSSE(token: string, onData: (data: StatsData) => void): () => void {
  const es = new EventSource(`https://junaitools.com/ws/?sse=1&token=${token}`);

  es.addEventListener('stats_update', (e) => {
    try {
      const data = JSON.parse(e.data);
      onData(data);
    } catch {
      // 解析失败，忽略
    }
  });

  es.onerror = () => {
    // SSE 连接失败，关闭连接（调用方应降级到轮询）
    es.close();
  };

  return () => es.close();
}
