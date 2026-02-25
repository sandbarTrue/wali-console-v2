#!/usr/bin/env node
/**
 * Wali Stats Collector
 * - Scans OpenClaw session JSONL files incrementally
 * - Parses Claude Code hooks JSONL
 * - Fetches brain-status from OpenClaw
 * - Outputs /tmp/wali-stats.json
 * - SCPs to Spaceship for dashboard access
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const SESSIONS_DIR = '/root/.openclaw/agents/main/sessions';
const CLAUDE_CODE_STATS = '/tmp/wali-claude-code-stats.jsonl';
const SCAN_STATE_FILE = '/tmp/wali-scan-state.json';
const OUTPUT_FILE = '/tmp/wali-stats.json';
const BRAIN_STATUS_URL = 'http://127.0.0.1:8089/brain-status';

// Cost rates per 1K tokens (output tokens)
const COST_RATES = {
  // provider/model : { input: $/1K, output: $/1K }
  'anthropic-oauth-proxy/claude-opus-4-6': { input: 0.015, output: 0.075 },
  'anthropic/claude-opus-4-6': { input: 0.015, output: 0.075 },
  'coco-proxy/coco': { input: 0, output: 0 },
  'zhipu/glm-4.7': { input: 0, output: 0 },
  'zhipu/glm-4-flash': { input: 0, output: 0 },
  'zhipu/glm-4-flash-250414': { input: 0, output: 0 },
  'minimax/minimax-m1': { input: 0, output: 0 },
};

function loadScanState() {
  try {
    return JSON.parse(fs.readFileSync(SCAN_STATE_FILE, 'utf8'));
  } catch {
    return { offsets: {}, models: {} };
  }
}

function saveScanState(state) {
  fs.writeFileSync(SCAN_STATE_FILE, JSON.stringify(state));
}

function getTimeRanges() {
  const now = new Date();
  // Today: start of day in UTC+8
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  // Adjust for UTC+8: we work in UTC so subtract 8 hours
  const utcOffset = 8 * 60 * 60 * 1000;
  const todayUTC = new Date(todayStart.getTime() - utcOffset);

  // Week: Monday start (UTC+8)
  const dayOfWeek = now.getDay();
  const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const weekStart = new Date(todayStart);
  weekStart.setDate(weekStart.getDate() - mondayOffset);
  const weekUTC = new Date(weekStart.getTime() - utcOffset);

  // Month start
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthUTC = new Date(monthStart.getTime() - utcOffset);

  // 5-hour window (Claude Max usage window)
  const fiveHoursAgo = new Date(now.getTime() - 5 * 60 * 60 * 1000);

  return {
    today: todayUTC.getTime(),
    week: weekUTC.getTime(),
    month: monthUTC.getTime(),
    fiveHour: fiveHoursAgo.getTime(),
  };
}

function getCostRate(modelKey) {
  if (COST_RATES[modelKey]) return COST_RATES[modelKey];
  // Try partial match
  for (const [key, rate] of Object.entries(COST_RATES)) {
    if (modelKey.includes(key) || key.includes(modelKey)) return rate;
  }
  // If it contains 'opus' or 'claude', assume paid
  if (modelKey.toLowerCase().includes('opus') || modelKey.toLowerCase().includes('claude')) {
    return { input: 0.015, output: 0.075 };
  }
  return { input: 0, output: 0 };
}

function scanSessions(state) {
  const models = state.models || {};
  const offsets = state.offsets || {};
  const timeRanges = getTimeRanges();

  let files;
  try {
    files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.jsonl'));
  } catch {
    console.error('Cannot read sessions directory');
    return models;
  }

  for (const file of files) {
    const filePath = path.join(SESSIONS_DIR, file);
    const stat = fs.statSync(filePath);
    const currentSize = stat.size;
    const lastOffset = offsets[file] || 0;

    if (currentSize <= lastOffset) continue;

    // Read from offset
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(currentSize - lastOffset);
    fs.readSync(fd, buf, 0, buf.length, lastOffset);
    fs.closeSync(fd);

    const content = buf.toString('utf8');
    const lines = content.split('\n').filter(l => l.trim());

    let currentProvider = null;
    let currentModel = null;

    for (const line of lines) {
      try {
        const entry = JSON.parse(line);

        if (entry.type === 'model_change') {
          currentProvider = entry.provider || '';
          currentModel = entry.modelId || '';
        }

        if (entry.type === 'message' && entry.message) {
          const msg = entry.message;
          if (msg.role === 'assistant' && msg.usage) {
            const usage = msg.usage;
            const provider = msg.provider || entry.provider || currentProvider || 'unknown';
            const model = msg.model || entry.model || currentModel || 'unknown';
            const modelKey = `${provider}/${model}`;
            const ts = new Date(msg.timestamp || entry.timestamp).getTime();

            if (!models[modelKey]) {
              models[modelKey] = {
                calls: 0,
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cost: 0,
                today: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
                week: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
                month: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
                fiveHour: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
              };
            }

            const m = models[modelKey];
            const inputTokens = usage.input || 0;
            const outputTokens = usage.output || 0;
            const cacheRead = usage.cacheRead || 0;
            const rate = getCostRate(modelKey);
            const callCost = (inputTokens * rate.input + outputTokens * rate.output) / 1000;

            m.calls++;
            m.input_tokens += inputTokens;
            m.output_tokens += outputTokens;
            m.cache_read_tokens += cacheRead;
            m.cost += callCost;

            if (ts >= timeRanges.today) {
              m.today.calls++;
              m.today.input_tokens += inputTokens;
              m.today.output_tokens += outputTokens;
              m.today.cost = (m.today.cost || 0) + callCost;
            }
            if (ts >= timeRanges.week) {
              m.week.calls++;
              m.week.input_tokens += inputTokens;
              m.week.output_tokens += outputTokens;
              m.week.cost = (m.week.cost || 0) + callCost;
            }
            if (ts >= timeRanges.month) {
              m.month.calls++;
              m.month.input_tokens += inputTokens;
              m.month.output_tokens += outputTokens;
              m.month.cost = (m.month.cost || 0) + callCost;
            }
            if (ts >= timeRanges.fiveHour) {
              m.fiveHour.calls++;
              m.fiveHour.input_tokens += inputTokens;
              m.fiveHour.output_tokens += outputTokens;
              m.fiveHour.cost = (m.fiveHour.cost || 0) + callCost;
            }
          }
        }
      } catch (e) {
        // Skip malformed lines
      }
    }

    offsets[file] = currentSize;
  }

  state.offsets = offsets;
  state.models = models;
  return models;
}

function parseClaudeCodeStats() {
  const result = {
    sessions: [],
    tool_usage: {},
    total_events: 0,
  };

  try {
    if (!fs.existsSync(CLAUDE_CODE_STATS)) return result;
    const content = fs.readFileSync(CLAUDE_CODE_STATS, 'utf8');
    const lines = content.split('\n').filter(l => l.trim());

    const sessionsMap = {};

    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        result.total_events++;

        if (entry.event === 'session_start') {
          sessionsMap[entry.session_id] = {
            id: entry.session_id,
            cwd: entry.cwd,
            started: entry.timestamp,
            ended: null,
            tools: 0,
            failures: 0,
          };
        } else if (entry.event === 'session_end') {
          if (sessionsMap[entry.session_id]) {
            sessionsMap[entry.session_id].ended = entry.timestamp;
          }
        } else if (entry.event === 'tool_use') {
          result.tool_usage[entry.tool] = (result.tool_usage[entry.tool] || 0) + 1;
          if (sessionsMap[entry.session_id]) {
            sessionsMap[entry.session_id].tools++;
          }
        } else if (entry.event === 'tool_failure') {
          result.tool_usage[entry.tool] = (result.tool_usage[entry.tool] || 0) + 1;
          if (sessionsMap[entry.session_id]) {
            sessionsMap[entry.session_id].failures++;
          }
        }
      } catch {}
    }

    result.sessions = Object.values(sessionsMap).slice(-20); // Last 20 sessions
  } catch {}

  return result;
}

/**
 * Parse Claude Code token usage from:
 * 1. openspec-bg screen logs (contains -p --output-format json results)
 * 2. Claude Code session JSONL files (assistant messages with usage)
 * Returns { model_name: { calls, input, output, cache_read } }
 */
function parseClaudeCodeTokens() {
  const byModel = {};
  
  // 1. Parse openspec-bg logs for JSON results
  const logDir = '/tmp/openspec-bg-logs';
  try {
    const logs = fs.readdirSync(logDir).filter(f => f.endsWith('.log'));
    for (const f of logs) {
      try {
        const content = fs.readFileSync(path.join(logDir, f), 'utf8');
        // Find result JSON from claude -p --output-format json
        const matches = content.match(/\{"type":"result"[^\n]*\}/g);
        if (matches) {
          for (const m of matches) {
            try {
              const result = JSON.parse(m);
              if (result.usage) {
                const u = result.usage;
                const key = 'claude-code/aggregated';
                if (!byModel[key]) byModel[key] = { calls: 0, input: 0, output: 0, cache_read: 0 };
                byModel[key].calls += (result.num_turns || 1);
                byModel[key].input += (u.input_tokens || 0);
                byModel[key].output += (u.output_tokens || 0);
                byModel[key].cache_read += (u.cache_read_input_tokens || 0);
              }
              // Also extract per-model usage
              if (result.modelUsage) {
                for (const [model, usage] of Object.entries(result.modelUsage)) {
                  const key = 'claude-code/' + model;
                  if (!byModel[key]) byModel[key] = { calls: 0, input: 0, output: 0, cache_read: 0 };
                  byModel[key].calls += 1;
                  byModel[key].input += (usage.inputTokens || 0);
                  byModel[key].output += (usage.outputTokens || 0);
                  byModel[key].cache_read += (usage.cacheReadInputTokens || 0);
                }
              }
            } catch(e) {}
          }
        }
      } catch(e) {}
    }
  } catch(e) {}

  // 2. Parse Claude Code session JSONL files
  const ccBaseDir = '/home/zhoujun.sandbar/.claude/projects';
  function scanCCDir(dir) {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fp = path.join(dir, entry.name);
        if (entry.isDirectory()) { scanCCDir(fp); continue; }
        if (!entry.name.endsWith('.jsonl')) continue;
        try {
          const lines = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
          for (const line of lines) {
            try {
              const j = JSON.parse(line);
              if (j.type === 'assistant' && j.message) {
                const model = j.message.model || 'unknown';
                const u = j.message.usage || {};
                const input = u.input_tokens || 0;
                const output = u.output_tokens || 0;
                const cache = u.cache_read_input_tokens || 0;
                // Only count if there's actual token data
                if (input > 0 || output > 0 || cache > 0) {
                  const key = 'claude-code/' + model;
                  if (!byModel[key]) byModel[key] = { calls: 0, input: 0, output: 0, cache_read: 0 };
                  byModel[key].calls++;
                  byModel[key].input += input;
                  byModel[key].output += output;
                  byModel[key].cache_read += cache;
                }
              }
            } catch(e) {}
          }
        } catch(e) {}
      }
    } catch(e) {}
  }
  scanCCDir(ccBaseDir);

  return byModel;
}

function fetchBrainStatus() {
  try {
    const output = execSync(`curl -s --max-time 3 ${BRAIN_STATUS_URL}`, { encoding: 'utf8' });
    return JSON.parse(output);
  } catch {
    return null;
  }
}

function scpToSpaceship() {
  const SSH_OPTS = '-o StrictHostKeyChecking=no -o ConnectTimeout=10 -P 21098 -i /root/.ssh/spaceship_rsa';
  const SSH_HOST = 'ztshkzhkyl@66.29.148.38';
  const REMOTE_DIR = '~/junaitools.com/wali-api';

  try {
    // Generate split JSON files locally for faster per-page loading
    try {
      const fullData = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
      // tasks-only: just wali_status (tasks + executions + verify)
      const tasksOnly = {
        generated_at: fullData.generated_at,
        wali_status: fullData.wali_status || null,
      };
      fs.writeFileSync('/tmp/wali-tasks.json', JSON.stringify(tasksOnly));
      console.log(`[${new Date().toISOString()}] Split tasks.json: ${Math.round(JSON.stringify(tasksOnly).length / 1024)}KB`);
    } catch (e) {
      console.error(`[${new Date().toISOString()}] Split JSON failed: ${e.message}`);
    }

    // SCP main stats.json
    execSync(
      `scp ${SSH_OPTS} ${OUTPUT_FILE} ${SSH_HOST}:${REMOTE_DIR}/stats.json`,
      { timeout: 30000 }
    );
    // SCP tasks.json (small, fast)
    if (fs.existsSync('/tmp/wali-tasks.json')) {
      execSync(
        `scp ${SSH_OPTS} /tmp/wali-tasks.json ${SSH_HOST}:${REMOTE_DIR}/tasks.json`,
        { timeout: 15000 }
      );
    }
    // Generate pre-compressed gzip for faster loading
    execSync(
      `ssh ${SSH_OPTS.replace('-P', '-p')} ${SSH_HOST} 'gzip -9 -k -f ${REMOTE_DIR}/stats.json ${REMOTE_DIR}/tasks.json 2>/dev/null'`,
      { timeout: 15000 }
    );
    console.log(`[${new Date().toISOString()}] SCP to Spaceship: OK`);
  } catch (e) {
    console.error(`[${new Date().toISOString()}] SCP to Spaceship failed: ${e.message}`);
  }
}

async function main() {
  console.log(`[${new Date().toISOString()}] Stats collector starting...`);

  // Load incremental state
  const state = loadScanState();

  // On first run or daily reset: clear time-based counters from models
  // We always recalculate time-based from offsets, so just reset time windows
  // Actually, for simplicity, on first run we do a full scan
  // Time-based counters need full data, so we need to re-scan all on counter reset
  // Better approach: always do full scan but use offsets for total counters
  // Let's keep it simple: full scan always for time counters, incremental for totals

  // Actually the simplest correct approach: 
  // - Total counters are accumulated incrementally in state
  // - Time-based counters (today/week/month) must be recalculated each run
  // So: reset time counters before scan, but keep total counters

  // Reset time-based counters
  for (const key of Object.keys(state.models || {})) {
    const m = state.models[key];
    m.today = { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 };
    m.week = { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 };
    m.month = { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 };
    m.fiveHour = { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 };
  }

  // For time-based accuracy, we need to re-scan all files for time windows
  // But that's expensive. Compromise: for time-based, only scan files modified recently
  // Actually, let's just do full scan each time but only parse lines we haven't seen
  // Problem: incremental scan means we can't re-classify old data into time windows
  
  // CORRECT APPROACH: Do a full scan each time (sessions are not that big)
  // Reset everything and scan from scratch
  state.offsets = {};
  state.models = {};

  const models = scanSessions(state);

  // Save state (with file offsets for potential future incremental)
  saveScanState(state);

  // Claude Code stats (sessions/tools)
  const claudeCode = parseClaudeCodeStats();

  // Claude Code token usage (from logs + JSONL)
  const ccTokens = parseClaudeCodeTokens();
  // Merge Claude Code token data into models map
  for (const [key, data] of Object.entries(ccTokens)) {
    if (!models[key]) {
      models[key] = {
        calls: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cost: 0,
        today: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
        week: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
        month: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
        fiveHour: { calls: 0, input_tokens: 0, output_tokens: 0, cost: 0 },
      };
    }
    models[key].calls += data.calls;
    models[key].input_tokens += data.input;
    models[key].output_tokens += data.output;
    models[key].cache_read_tokens += (data.cache_read || 0);
    // All Claude Code usage is "today" for now (we don't have timestamps per call)
    models[key].today.calls += data.calls;
    models[key].today.input_tokens += data.input;
    models[key].today.output_tokens += data.output;
    models[key].month.calls += data.calls;
    models[key].month.input_tokens += data.input;
    models[key].month.output_tokens += data.output;
  }
  claudeCode.token_usage = ccTokens;

  // Brain status
  const brainStatus = fetchBrainStatus();

  // Zhipu quota data (from scraper)
  let zhipuQuota = null;
  try {
    const zf = '/tmp/wali-zhipu-quota.json';
    if (fs.existsSync(zf)) {
      zhipuQuota = JSON.parse(fs.readFileSync(zf, 'utf8'));
    }
  } catch(e) { console.log('Zhipu quota not available:', e.message); }

  // Claude.ai quota data (from scraper)
  let claudeQuota = null;
  try {
    const cf = '/tmp/wali-claude-quota.json';
    if (fs.existsSync(cf)) {
      claudeQuota = JSON.parse(fs.readFileSync(cf, 'utf8'));
    }
  } catch(e) { console.log('Claude quota not available:', e.message); }

  // Count sessions
  let totalSessions = 0;
  let todaySessions = 0;
  try {
    const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.jsonl'));
    totalSessions = files.length;
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
    for (const f of files) {
      const fp = path.join(SESSIONS_DIR, f);
      const st = fs.statSync(fp);
      if (st.mtime.toISOString().startsWith(todayStr)) todaySessions++;
    }
  } catch(e) {}

  // Claude Max 20x: aggregate claude models for 5h window
  const claudeModels = Object.entries(models).filter(([k]) => 
    k.includes('claude') || k.includes('anthropic')
  );
  const claude5h = {
    calls: claudeModels.reduce((a, [,m]) => a + (m.fiveHour?.calls || 0), 0),
    input_tokens: claudeModels.reduce((a, [,m]) => a + (m.fiveHour?.input_tokens || 0), 0),
    output_tokens: claudeModels.reduce((a, [,m]) => a + (m.fiveHour?.output_tokens || 0), 0),
    cost: claudeModels.reduce((a, [,m]) => a + (m.fiveHour?.cost || 0), 0),
  };

  // Build output
  const output = {
    generated_at: new Date().toISOString(),
    models,
    brain_status: brainStatus,
    claude_code: claudeCode,
    zhipu_quota: zhipuQuota?.zhipu || null,
    claude_quota: claudeQuota?.claude || null,
    claude_max: {
      plan: 'Max 20x',
      price: '$200/mo',
      window_hours: 5,
      window_usage: claude5h,
      total_cost: claudeModels.reduce((a, [,m]) => a + m.cost, 0),
    },
    sessions: {
      total: totalSessions,
      today: todaySessions,
    },
  };

  // Merge real-time status from wali-status provider
  try {
    const waliProvider = require('/root/.openclaw/workspace/collectors/providers/wali-status.js');
    const config = JSON.parse(fs.readFileSync('/root/.openclaw/workspace/collectors/config.json', 'utf8'));
    output.wali_status = await waliProvider.collectWaliStatus(config);
  } catch (e) {
    console.log(`[${new Date().toISOString()}] Warning: wali-status provider failed: ${e.message}`);
    // Fallback to static file
    try {
      const statusFile = '/tmp/wali-status.json';
      if (fs.existsSync(statusFile)) {
        output.wali_status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      }
    } catch {}
  }

  // Collect ClawMetry OTLP metrics (precise cost/token data)
  try {
    const gwToken = JSON.parse(fs.readFileSync('/root/.openclaw/openclaw.json', 'utf8')).gateway?.auth?.token;
    if (gwToken) {
      const http = require('http');
      const fetchCM = (endpoint) => new Promise((resolve) => {
        const req = http.get(`http://localhost:8900/api/${endpoint}`, {
          headers: { 'Authorization': `Bearer ${gwToken}` },
          timeout: 5000,
        }, (res) => {
          let data = '';
          res.on('data', c => data += c);
          res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
        });
        req.on('error', () => resolve(null));
        req.on('timeout', () => { req.destroy(); resolve(null); });
      });

      const [cmOverview, cmSessions, cmCrons] = await Promise.all([
        fetchCM('overview'),
        fetchCM('sessions'),
        fetchCM('crons'),
      ]);

      output.clawmetry = {
        available: true,
        overview: cmOverview?.error ? null : cmOverview,
        active_sessions: cmSessions?.sessions?.length || 0,
        cron_jobs: cmCrons?.jobs?.length || 0,
        cron_enabled: cmCrons?.jobs?.filter(j => j.enabled)?.length || 0,
      };

      // Read OTLP metrics file for precise cost data
      const metricsFile = '/root/.openclaw/workspace/.clawmetry-metrics.json';
      if (fs.existsSync(metricsFile)) {
        const metrics = JSON.parse(fs.readFileSync(metricsFile, 'utf8'));
        const now = Date.now() / 1000;
        const todayStart = new Date().setHours(0,0,0,0) / 1000 - 8*3600; // UTC+8

        let otlpTotalCost = 0, otlpTodayCost = 0;
        let otlpTotalTokens = 0, otlpTodayTokens = 0;
        for (const entry of (metrics.cost || [])) {
          otlpTotalCost += entry.usd || 0;
          if (entry.timestamp >= todayStart) otlpTodayCost += entry.usd || 0;
        }
        for (const entry of (metrics.tokens || [])) {
          const total = (entry.input || 0) + (entry.output || 0);
          otlpTotalTokens += total;
          if (entry.timestamp >= todayStart) otlpTodayTokens += total;
        }

        output.clawmetry.otlp = {
          has_data: (metrics.cost || []).length > 0,
          total_cost: Math.round(otlpTotalCost * 10000) / 10000,
          today_cost: Math.round(otlpTodayCost * 10000) / 10000,
          total_tokens: otlpTotalTokens,
          today_tokens: otlpTodayTokens,
          data_points: (metrics.cost || []).length,
          last_received: metrics._last_received || 0,
        };
      }
    }
  } catch (e) {
    console.log(`[${new Date().toISOString()}] Warning: ClawMetry integration: ${e.message}`);
    output.clawmetry = { available: false, error: e.message };
  }

  // Collect skills from filesystem
  try {
    const skills = [];
    const customDir = '/root/.openclaw/workspace/skills';
    const builtinDir = '/root/.nvm/versions/node/v24.10.0/lib/node_modules/openclaw/skills';

    for (const [dir, type] of [[customDir, 'custom'], [builtinDir, 'builtin']]) {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const skillMd = path.join(dir, name, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        let description = '';
        try {
          const content = fs.readFileSync(skillMd, 'utf8');
          // Extract description from frontmatter or first paragraph
          const descMatch = content.match(/^description:\s*(.+)/m);
          if (descMatch) description = descMatch[1].trim();
          else {
            const firstPara = content.split('\n').find(l => l.trim() && !l.startsWith('#') && !l.startsWith('---'));
            if (firstPara) description = firstPara.trim().substring(0, 100);
          }
        } catch {}
        skills.push({ name, type, status: 'active', description, path: path.join(dir, name) });
      }
    }
    output.skills = skills;
  } catch (e) {
    console.log(`[${new Date().toISOString()}] Warning: skills scan failed: ${e.message}`);
    output.skills = [];
  }

  // Collect cron jobs from local jobs.json
  try {
    const cronFile = '/root/.openclaw/cron/jobs.json';
    if (fs.existsSync(cronFile)) {
      const cronData = JSON.parse(fs.readFileSync(cronFile, 'utf8'));
      output.crons = cronData.jobs || [];
    } else {
      output.crons = [];
    }
  } catch (e) {
    output.crons = [];
    console.log(`[${new Date().toISOString()}] Warning: cron read: ${e.message}`);
  }

  // Write output (minified to reduce size — 136KB vs 220KB pretty-printed)
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(output));
  console.log(`[${new Date().toISOString()}] Stats written to ${OUTPUT_FILE}`);
  console.log(`[${new Date().toISOString()}] Models found: ${Object.keys(models).join(', ')}`);
  for (const [key, m] of Object.entries(models)) {
    console.log(`  ${key}: ${m.calls} calls, ${m.input_tokens} in, ${m.output_tokens} out, $${m.cost.toFixed(4)}`);
  }

  // SCP to Spaceship
  scpToSpaceship();

  console.log(`[${new Date().toISOString()}] Done.`);
}

main().catch(e => console.error('Fatal:', e));
