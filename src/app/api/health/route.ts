// GET /api/health
// 调用 scripts/health-check.sh，解析 JSON 输出并返回给前端

import { execFile } from 'node:child_process';
import path from 'node:path';

import { NextResponse } from 'next/server';

import type { HealthStatus, ServiceHealth } from '@/types';

type ScriptService = {
  name: string;
  status: 'up' | 'down' | 'slow';
  latency_ms?: number;
  error?: string;
};

type ScriptOutput = {
  services: ScriptService[];
  overall: 'healthy' | 'degraded';
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function parseScriptOutput(raw: string): ScriptOutput {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new Error('invalid_json_root');
  }

  const services = parsed.services;
  const overall = parsed.overall;

  if (!Array.isArray(services)) {
    throw new Error('invalid_services');
  }
  if (overall !== 'healthy' && overall !== 'degraded') {
    throw new Error('invalid_overall');
  }

  const normalized: ScriptService[] = services.map((svc) => {
    if (!isRecord(svc)) {
      throw new Error('invalid_service_item');
    }
    const name = svc.name;
    const status = svc.status;
    const latency = svc.latency_ms;
    const error = svc.error;

    if (typeof name !== 'string') {
      throw new Error('invalid_service_name');
    }
    if (status !== 'up' && status !== 'down' && status !== 'slow') {
      throw new Error('invalid_service_status');
    }

    const out: ScriptService = { name, status };
    if (typeof latency === 'number' && Number.isFinite(latency)) {
      out.latency_ms = latency;
    }
    if (typeof error === 'string' && error.length > 0) {
      out.error = error;
    }
    return out;
  });

  return { services: normalized, overall };
}

function computeOverall(services: ServiceHealth[]): HealthStatus['overall'] {
  const upCount = services.filter((s) => s.status === 'up').length;
  const downCount = services.filter((s) => s.status === 'down').length;
  const slowCount = services.filter((s) => s.status === 'slow').length;

  if (upCount === services.length && services.length > 0) return 'healthy';
  if (downCount === services.length && services.length > 0) return 'down';
  if (slowCount > 0 || downCount > 0) return 'degraded';
  return 'degraded';
}

function runHealthCheck(timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  const scriptPath = path.join(process.cwd(), 'scripts', 'health-check.sh');
  return new Promise((resolve, reject) => {
    execFile('bash', [scriptPath, '--json'], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export async function GET() {
  try {
    const { stdout } = await runHealthCheck(5000);
    const script = parseScriptOutput(stdout);

    const services: ServiceHealth[] = script.services.map((s) => {
      const latency_ms = s.latency_ms;
      const isSlow = typeof latency_ms === 'number' && latency_ms > 1000;
      const status: ServiceHealth['status'] = s.status === 'up' && isSlow ? 'slow' : s.status;

      return {
        name: s.name,
        status,
        latency_ms,
        error: s.error,
      };
    });

    const payload: HealthStatus = {
      services,
      overall: computeOverall(services),
      checked_at: new Date().toISOString(),
    };

    return NextResponse.json(payload);
  } catch (e) {
    const err = e as { code?: unknown; signal?: unknown; killed?: unknown };
    const isTimeout = err?.code === 'ETIMEDOUT' || err?.signal === 'SIGTERM' || err?.killed === true;

    if (isTimeout) {
      return NextResponse.json({ error: 'health_check_timeout' }, { status: 503 });
    }

    return NextResponse.json({ error: 'internal_error', details: String(e) }, { status: 500 });
  }
}

