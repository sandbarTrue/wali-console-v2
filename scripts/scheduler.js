/**
 * scheduler.js - L1+L2 任务调度器
 *
 * 被 event-daemon.js require 使用
 *
 * L1 调度：选择下一个可执行的大任务
 * L2 调度：选择某大任务内下一个可执行的 execution
 * Proposal 自动生成：检查 PROPOSED 状态任务并生成 proposal
 *
 * 新工作流 (v2.1):
 * - PROPOSED → (L2-1 生成 proposal) → PENDING_PROPOSAL_REVIEW → (确认) → REGISTERED
 * - REGISTERED → (L2-2 编码) → EXECUTING → (完成) → AUTO_VERIFYING
 * - AUTO_VERIFYING → (L2-3 跑 verify.sh) → MANUAL_VERIFYING
 * - MANUAL_VERIFYING → (L2-4 Opus 截图) → PENDING_FINAL_REVIEW → (确认) → COMPLETED
 *
 * 数据结构（v2）:
 * - task.executions: 执行记录列表（调度单元）
 * - execution.steps: 具体步骤列表（展示用，不调度）
 * - execution.executor: claude-code | glm5-agent | minimax-agent | opus | script
 * - execution.type: proposal | coding | auto-verify | screenshot-verify (新增)
 */

const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const TASK_QUEUE_PATH = '/root/.openclaw/workspace/task-queue.json';
const WORKSPACE_PATH = '/root/.openclaw/workspace';
const RUN_SH_PATH = '/root/.openclaw/workspace/skills/openspec-bg/scripts/run.sh';
const VERIFY_SH_PATH = '/root/.openclaw/workspace/scripts/verify.sh';
const VERIFY_RUNNER_SH_PATH = '/root/.openclaw/workspace/scripts/verify-runner.sh';
const SCREENSHOT_VERIFY_SH_PATH = '/root/.openclaw/workspace/scripts/screenshot-verify.sh';
const GENERATE_PROPOSAL_SH_PATH = '/root/.openclaw/workspace/scripts/generate-proposal.sh';
const NOTIFY_SH_PATH = '/root/.openclaw/workspace/scripts/notify.sh';
const WAKE_CEO_SH_PATH = '/root/.openclaw/workspace/scripts/wake-ceo.sh';
const PROPOSALS_DIR = '/root/.openclaw/workspace/proposals';
const TASK_DONE_DIR = '/tmp';

// ========== 统一完成协议：写 task-done JSON ==========
function writeTaskDoneJson(taskId, executionId, execution, success, resultData) {
  const sessionName = `agent-${executionId}`;
  const doneData = {
    type: 'result',
    subtype: success ? 'success' : 'error',
    task_id: taskId,
    exec_id: executionId,
    executor: execution.executor || 'unknown',
    model: execution.model || 'unknown',
    session_name: sessionName,
    duration_ms: execution.duration_ms || (resultData && resultData.duration_ms) || 0,
    num_turns: execution.turns || (resultData && resultData.turns) || 0,
    total_cost_usd: execution.cost_usd || (resultData && resultData.cost_usd) || 0,
    result: execution.error || (resultData && resultData.error) || (success ? 'Execution completed' : 'Execution failed'),
    is_error: !success,
    timestamp: new Date().toISOString()
  };

  const donePath = path.join(TASK_DONE_DIR, `task-done-${sessionName}.json`);
  try {
    fs.writeFileSync(donePath, JSON.stringify(doneData, null, 2));
    log('Wrote task-done JSON:', donePath);
  } catch (e) {
    log('Failed to write task-done JSON:', e.message);
  }
}

// 正在生成 proposal 的任务集合（防止并发）
const generatingProposals = new Set();

// 动态降级状态
let currentMaxCC = 5; // 初始 CC 并发上限
let currentMaxAgent = 5; // 初始 agent 并发上限
let throttleUntil = 0; // 降级恢复时间戳

// 日志前缀
function log(...args) {
  console.log('[scheduler]', ...args);
}

// 原子性写入 JSON
function writeJsonAtomic(filepath, data) {
  const tmpPath = filepath + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filepath);
}

// 读取 task-queue.json
function readTaskQueue() {
  try {
    const content = fs.readFileSync(TASK_QUEUE_PATH, 'utf-8');
    return JSON.parse(content);
  } catch (e) {
    log('Error reading task-queue.json:', e.message);
    return { version: 2, config: { maxConcurrent: 2, maxConcurrentCC: 5, maxAgentConcurrent: 5, maxRetries: 3 }, tasks: [] };
  }
}

// 写入 task-queue.json
function writeTaskQueue(data) {
  try {
    writeJsonAtomic(TASK_QUEUE_PATH, data);
    return true;
  } catch (e) {
    log('Error writing task-queue.json:', e.message);
    return false;
  }
}

// 获取任务状态
function getTaskState(queue, taskId) {
  return queue.tasks.find(t => t.id === taskId);
}

// 获取任务的 executions（向后兼容 phases）
function getExecutions(task) {
  // 新格式用 executions，旧格式用 phases
  return task.executions || task.phases || [];
}

// 更新任务状态
function updateTaskState(taskId, newState) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);
  if (!task) {
    log('Task not found for state update:', taskId);
    return false;
  }
  const oldState = task.state;
  task.state = newState;

  // 记录状态转换
  if (!task.transitions) task.transitions = [];
  task.transitions.push({
    from: oldState,
    to: newState,
    at: new Date().toISOString()
  });

  // 当转换到 PENDING_APPROVAL 时，自动关联 proposal 文件
  if (newState === 'PENDING_APPROVAL') {
    const proposalPath = path.join(PROPOSALS_DIR, taskId + '.md');
    if (fs.existsSync(proposalPath) && !task.proposal) {
      task.proposal = 'proposals/' + taskId + '.md';
    }
  }

  if (writeTaskQueue(queue)) {
    log('Task', taskId, 'state:', oldState, '->', newState);
    return true;
  }
  return false;
}

// 检查依赖是否满足（L1 层面：depends_on 全部已 NOTIFIED）
function areDependenciesMet(queue, task) {
  if (!task.depends_on || task.depends_on.length === 0) {
    return true;
  }
  for (const depId of task.depends_on) {
    const depTask = getTaskState(queue, depId);
    if (!depTask || depTask.state !== 'NOTIFIED') {
      return false;
    }
  }
  return true;
}

// 检查 execution 依赖是否满足
function areExecutionDependenciesMet(executions, execution) {
  if (!execution.depends_on || execution.depends_on.length === 0) {
    return true;
  }
  for (const depId of execution.depends_on) {
    const depExec = executions.find(e => e.id === depId);
    if (!depExec || (depExec.state !== 'completed' && depExec.state !== 'done' && depExec.state !== 'verified')) {
      return false;
    }
  }
  return true;
}

// 统计当前执行中的任务数量
function countExecutingTasks(queue) {
  return queue.tasks.filter(t => t.state === 'EXECUTING').length;
}

// 获取运行中的 execution 数量（按池分类）
function getRunningCount(queue, pool) {
  let count = 0;
  for (const task of queue.tasks) {
    const executions = getExecutions(task);
    for (const exec of executions) {
      if (exec.state !== 'running') continue;
      if (pool === 'cc' && exec.executor === 'claude-code') count++;
      if (pool === 'agent' && (exec.executor === 'glm5-agent' || exec.executor === 'minimax-agent' || exec.executor === 'glm5')) count++;
    }
  }
  return count;
}

// 动态降级：execution 超时时触发
function onExecutionTimeout(execution) {
  const queue = readTaskQueue();
  const config = queue.config || {};

  if (execution.executor === 'claude-code') {
    const minCC = config.minConcurrentCC || 1;
    currentMaxCC = Math.max(minCC, currentMaxCC - 1);
    throttleUntil = Date.now() + (config.throttleCooldown || 300) * 1000;
    log('[throttle] CC并发降级:', currentMaxCC);
  } else if (execution.executor === 'glm5-agent' || execution.executor === 'minimax-agent' || execution.executor === 'glm5') {
    const minAgent = config.minAgentConcurrent || 1;
    currentMaxAgent = Math.max(minAgent, currentMaxAgent - 1);
    throttleUntil = Date.now() + (config.throttleCooldown || 300) * 1000;
    log('[throttle] Agent并发降级:', currentMaxAgent);
  }
}

// 检查并恢复并发限制
function checkThrottleRecovery(queue) {
  const config = queue.config || {};
  const maxCC = config.maxConcurrentCC || 5;
  const maxAgent = config.maxAgentConcurrent || 5;

  if (Date.now() > throttleUntil) {
    if (currentMaxCC < maxCC) {
      currentMaxCC = maxCC;
      log('[throttle] CC并发恢复:', currentMaxCC);
    }
    if (currentMaxAgent < maxAgent) {
      currentMaxAgent = maxAgent;
      log('[throttle] Agent并发恢复:', currentMaxAgent);
    }
  }
}

// 检查执行器池是否有空位
function hasPoolCapacity(queue, executor) {
  if (executor === 'claude-code') {
    const running = getRunningCount(queue, 'cc');
    return running < currentMaxCC;
  }
  if (executor === 'glm5-agent' || executor === 'minimax-agent' || executor === 'glm5') {
    const running = getRunningCount(queue, 'agent');
    return running < currentMaxAgent;
  }
  // opus/script 不限制
  return true;
}

// 获取当前降级状态
function getThrottleStatus() {
  return {
    currentMaxCC,
    currentMaxAgent,
    throttled: Date.now() < throttleUntil,
    throttleUntil: throttleUntil > 0 ? new Date(throttleUntil).toISOString() : null
  };
}

// 从 proposal 提取指定 section 内容
function extractSection(content, sectionName) {
  const regex = new RegExp('##\\s*' + sectionName + '[\\s\\S]*?(?=##|$)', 'i');
  const match = content.match(regex);
  if (match) {
    // 提取前 3 行非空内容
    const lines = match[0].split('\n').filter(l => l.trim() && !l.startsWith('#')).slice(0, 3);
    return lines.join('\n').trim() || '(未填写)';
  }
  return '(未找到)';
}

// 发送审批请求通知
// 飞书 IM API 配置
const NOTIFY_CHAT_ID = process.env.NOTIFY_CHAT_ID || 'oc_65c02a2595b09ed2cc8efc4871363e4c';
const SCHED_APP_ID = process.env.FEISHU_APP_ID || 'cli_a3107947517f500e';
const SCHED_APP_SECRET = process.env.FEISHU_APP_SECRET || (() => {
  try { return JSON.parse(fs.readFileSync('/root/.openclaw/openclaw.json', 'utf8')).channels.feishu.appSecret; } catch(e) { return ''; }
})();

var _schedToken = null;
var _schedTokenExpiry = 0;
function getSchedulerToken(callback) {
  var now = Date.now();
  if (_schedToken && now < _schedTokenExpiry) return callback(null, _schedToken);
  var https = require('https');
  var body = JSON.stringify({ app_id: SCHED_APP_ID, app_secret: SCHED_APP_SECRET });
  var req = https.request({
    hostname: 'open.feishu.cn', path: '/open-apis/auth/v3/tenant_access_token/internal',
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
  }, function(res) {
    var data = '';
    res.on('data', function(c) { data += c; });
    res.on('end', function() {
      try {
        var j = JSON.parse(data);
        if (j.tenant_access_token) { _schedToken = j.tenant_access_token; _schedTokenExpiry = now + 5400000; callback(null, _schedToken); }
        else callback(new Error('no token'));
      } catch(e) { callback(e); }
    });
  });
  req.on('error', callback);
  req.write(body);
  req.end();
}

function sendApprovalRequest(task) {
  const proposalPath = path.join(PROPOSALS_DIR, task.id + '.md');

  if (!fs.existsSync(proposalPath)) {
    log('Proposal file not found for approval request:', proposalPath);
    return false;
  }

  try {
    const proposal = fs.readFileSync(proposalPath, 'utf-8');
    const intent = extractSection(proposal, 'Intent');
    const inScope = extractSection(proposal, 'In Scope');
    const approach = extractSection(proposal, 'Approach');

    // 解析 verify 块信息
    const verifyMatch = proposal.match(/verify:\s*\n\s*type:\s*(\w+)/);
    const verifyType = verifyMatch ? verifyMatch[1] : '未知';
    const checkCount = (proposal.match(/- name:/g) || []).length;
    const taskType = (task.type || 'feature').toLowerCase();

    // 类型标签颜色
    const typeColors = { research: 'turquoise', bugfix: 'red', feature: 'blue', ops: 'purple' };
    const headerColor = typeColors[taskType] || 'orange';

    // 提取 Tasks 列表（只取前5个）
    const tasksMatch = proposal.match(/##\s*Tasks[\s\S]*?(?=##|$)/);
    let tasksText = '';
    if (tasksMatch) {
      const taskItems = tasksMatch[0].match(/- \[ \] (.+)/g) || [];
      tasksText = taskItems.slice(0, 5).map(t => t.replace('- [ ] ', '☐ ')).join('\n');
      if (taskItems.length > 5) tasksText += '\n☐ ... (共' + taskItems.length + '项)';
    }

    // 提取具体验证项
    let verifyChecks = '';
    const verifyBlockMatch = proposal.match(/verify:[\s\S]*?checks:[\s\S]*?(?=```|\Z)/);
    if (verifyBlockMatch) {
      const checkItems = verifyBlockMatch[0].match(/- name: "(.+)"/g) || [];
      verifyChecks = checkItems.slice(0, 5).map(c => c.replace('- name: ', '• ').replace(/"/g, '')).join('\n');
      if (checkItems.length > 5) verifyChecks += '\n• ... (共' + checkItems.length + '项)';
    }

    // 根据 task type 确定执行人
    const executorMap = { research: 'Kola/GLM-5 子Agent', bugfix: 'Coco (GPT-5)', feature: 'Coco (GPT-5)', ops: 'Kola 直接执行' };
    const executor = executorMap[taskType] || '待分配';

    // 构建飞书互动卡片
    const card = {
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: {
          title: { tag: 'plain_text', content: '📋 新提案待确认: ' + task.name },
          template: headerColor
        },
        elements: [
          {
            tag: 'markdown',
            content: '**类型:** ' + taskType + '  |  **Task ID:** `' + task.id + '`\n\n' +
              '📌 **目的:** ' + intent.substring(0, 150) + '\n\n' +
              '📑 **范围:** ' + inScope.substring(0, 200) + (inScope.length > 200 ? '...' : '') + '\n'
          }
        ]
      }
    };

    // 添加 Approach（如果有）
    if (approach && approach.length > 10) {
      card.card.elements.push({
        tag: 'markdown',
        content: '🛠️ **方案:** ' + approach.substring(0, 150) + (approach.length > 150 ? '...' : '')
      });
    }

    // 添加 Tasks
    if (tasksText) {
      card.card.elements.push({
        tag: 'markdown',
        content: '📝 **任务:**\n' + tasksText
      });
    }

    // 分配给谁
    card.card.elements.push({
      tag: 'markdown',
      content: '👤 **执行人:** ' + executor
    });

    // 验收信息 + 操作提示
    card.card.elements.push(
      { tag: 'hr' },
      {
        tag: 'markdown',
        content: '🔍 **验收 (' + verifyType + '):**\n' + (verifyChecks || checkCount + ' 项检查')
      },
      {
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '📄 查看完整提案文档' },
            type: 'primary',
            url: 'https://feishu.cn/docx/V2vedgz0BoCqczxvyVrl6YCbgWf'
          }
        ]
      },
      {
        tag: 'note',
        elements: [
          { tag: 'plain_text', content: '👉 在群里 @kola 回复: "确认 ' + task.id + '" 或 "拒绝 ' + task.id + ' 原因"' }
        ]
      }
    );

    // 通过 IM API 发送卡片到飞书群
    getSchedulerToken(function(err, token) {
      if (err) { log('Failed to get token for approval card:', err.message); return; }
      const https = require('https');
      const msgBody = JSON.stringify({
        receive_id: NOTIFY_CHAT_ID,
        msg_type: 'interactive',
        content: JSON.stringify(card.card)
      });
      const req = https.request({
        hostname: 'open.feishu.cn',
        path: '/open-apis/im/v1/messages?receive_id_type=chat_id',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token,
          'Content-Length': Buffer.byteLength(msgBody)
        }
      }, (res) => {
        let body = '';
        res.on('data', (chunk) => body += chunk);
        res.on('end', () => {
          try {
            const result = JSON.parse(body);
            if (result.code === 0) {
              log('Approval card sent to Feishu for task:', task.id);
            } else {
              log('Feishu IM API error:', body);
            }
          } catch (e) {
            log('Feishu IM API response parse error:', body);
          }
        });
      });

      req.on('error', (e) => {
        log('Feishu IM API request failed:', e.message);
      });

      req.write(msgBody);
      req.end();
    });

    log('Approval request sent for task:', task.id);
    return true;
  } catch (e) {
    log('Failed to send approval request:', e.message);
    return false;
  }
}

// 检查并处理 PROPOSED 任务
function processProposedTasks() {
  const queue = readTaskQueue();
  const proposedTasks = queue.tasks.filter(t => t.state === 'PROPOSED');

  if (proposedTasks.length === 0) {
    return null;
  }

  log('Found', proposedTasks.length, 'PROPOSED tasks');

  for (const task of proposedTasks) {
    // 跳过正在生成的任务
    if (generatingProposals.has(task.id)) {
      log('Task', task.id, 'is generating proposal, skipping');
      continue;
    }

    const proposalPath = path.join(PROPOSALS_DIR, task.id + '.md');

    if (!fs.existsSync(proposalPath)) {
      // Proposal 不存在，触发生成
      log('Triggering proposal generation for:', task.id);
      generatingProposals.add(task.id);

      execFile('bash', [GENERATE_PROPOSAL_SH_PATH, task.id], { timeout: 360000 }, (err, stdout, stderr) => {
        generatingProposals.delete(task.id);

        if (err) {
          log('Proposal generation failed for', task.id + ':', err.message);
          handleBlock(task.id, 'proposal 生成失败: ' + err.message);
          return;
        }

        log('Proposal generated for', task.id);

        // 检查生成的 proposal 是否有 verify 块
        const generatedContent = fs.readFileSync(proposalPath, 'utf-8');
        if (!/^verify:/m.test(generatedContent)) {
          log('Generated proposal missing verify block, attempting to add...');
          // 再次调用补写 verify
          execFile('bash', [GENERATE_PROPOSAL_SH_PATH, task.id], { timeout: 120000 }, (err2) => {
            if (err2) {
              log('Failed to add verify block:', err2.message);
            }
            // 无论如何都改为 PENDING_APPROVAL
            updateTaskState(task.id, 'PENDING_APPROVAL');
            const q = readTaskQueue();
            const t = getTaskState(q, task.id);
            if (t) sendApprovalRequest(t);
          });
        } else {
          // Proposal 完整，改为 PENDING_APPROVAL
          updateTaskState(task.id, 'PENDING_APPROVAL');
          const q = readTaskQueue();
          const t = getTaskState(q, task.id);
          if (t) sendApprovalRequest(t);
        }
      });

      // 一次只生成一个 proposal（避免并发调 GLM-5）
      return { task: task.id, action: 'generating' };
    } else {
      // Proposal 已存在，检查是否有 verify 块
      const content = fs.readFileSync(proposalPath, 'utf-8');
      if (!/^verify:/m.test(content)) {
        // 缺少 verify 块，触发补写
        log('Proposal exists but missing verify block for', task.id);
        generatingProposals.add(task.id);

        execFile('bash', [GENERATE_PROPOSAL_SH_PATH, task.id], { timeout: 120000 }, (err) => {
          generatingProposals.delete(task.id);

          if (err) {
            log('Failed to add verify block for', task.id + ':', err.message);
          }

          // 改为 PENDING_APPROVAL
          updateTaskState(task.id, 'PENDING_APPROVAL');
          const q = readTaskQueue();
          const t = getTaskState(q, task.id);
          if (t) sendApprovalRequest(t);
        });

        return { task: task.id, action: 'adding_verify' };
      } else {
        // Proposal 完整，直接改为 PENDING_APPROVAL
        log('Proposal complete for', task.id + ', setting to PENDING_APPROVAL');
        updateTaskState(task.id, 'PENDING_APPROVAL');
        sendApprovalRequest(task);
        return { task: task.id, action: 'pending_approval' };
      }
    }
  }

  return null;
}

// ========== 根据任务类型自动创建 executions ==========
function createExecutionsForTask(task) {
  const taskType = (task.type || 'feature').toLowerCase();
  const proposalPath = path.join(PROPOSALS_DIR, task.id + '.md');
  let proposalContent = '';
  try {
    if (fs.existsSync(proposalPath)) {
      proposalContent = fs.readFileSync(proposalPath, 'utf-8');
    }
  } catch (e) { /* ignore */ }

  // 从 proposal 中提取任务描述
  const description = task.name || task.description || 'Unknown task';

  switch (taskType) {
    case 'research':
      // 调研任务：Opus spawn 子 agent 做调研，完成后 Opus 验证
      return [
        {
          id: task.id + '-research-1',
          type: 'research',
          executor: 'opus',
          model: 'opus-4.6',
          state: 'pending',
          name: '调研: ' + description,
          description: '调研: ' + description,
          order: 1
        },
        {
          id: task.id + '-verify-1',
          type: 'auto-verify',
          executor: 'script',
          state: 'pending',
          depends_on: [task.id + '-research-1'],
          name: '自动验证',
          description: '自动验证',
          order: 2
        }
      ];

    case 'bugfix':
    case 'feature':
      // 编码任务：Coco 编码 → auto-verify
      return [
        {
          id: task.id + '-coding-1',
          type: 'coding',
          executor: 'coco',
          model: 'gpt-5',
          state: 'pending',
          name: '编码: ' + description,
          description: '编码: ' + description,
          order: 1
        },
        {
          id: task.id + '-verify-1',
          type: 'auto-verify',
          executor: 'script',
          state: 'pending',
          depends_on: [task.id + '-coding-1'],
          name: '自动验证',
          description: '自动验证',
          order: 2
        }
      ];

    case 'ops':
      // 运维任务：Opus 直接执行，完成后自动验证
      return [
        {
          id: task.id + '-ops-1',
          type: 'ops',
          executor: 'opus',
          model: 'opus-4.6',
          state: 'pending',
          name: '运维: ' + description,
          description: '运维: ' + description,
          order: 1
        },
        {
          id: task.id + '-verify-1',
          type: 'auto-verify',
          executor: 'script',
          state: 'pending',
          depends_on: [task.id + '-ops-1'],
          name: '自动验证',
          description: '自动验证',
          order: 2
        }
      ];

    default:
      // 默认走编码流程
      return [{
        id: task.id + '-exec-1',
        type: 'coding',
        executor: 'coco',
        model: 'gpt-5',
        state: 'pending',
        description: description,
        order: 1
      }];
  }
}

// ========== 多 executor 启动函数 ==========

// Coco 启动
function startCoco(task, execution, taskDescription) {
  const cwd = execution.cwd || WORKSPACE_PATH;
  const sessionName = 'coco-' + task.id;
  
  log('Starting Coco for', task.id, 'in session', sessionName);
  
  // 记录实际 prompt 到 execution
  {
    const q = readTaskQueue();
    const t = getTaskState(q, task.id);
    if (t) {
      const execs = getExecutions(t);
      const e = execs && execs.find(ex => ex.id === execution.id);
      if (e) {
        e.prompt = taskDescription;
        e.started_at = new Date().toISOString();
        if (!t.executions) t.executions = execs;
        writeTaskQueue(q);
      }
    }
  }
  
  // 用 screen 启动 coco -p --yolo，完成后自动回调 scheduler
  const callbackScript = path.join(__dirname, 'coco-callback.sh');
  const logFile = '/tmp/' + sessionName + '.log';
  const escapedPrompt = taskDescription.replace(/'/g, "'\\''");
  
  execFile('screen', [
    '-dmS', sessionName,
    'bash', '-c',
    'cd ' + cwd + " && /root/.local/bin/coco -p --yolo '" + escapedPrompt + "' > " + logFile + " 2>&1; " +
      'EXIT_CODE=$?; ' +
      'echo "EXIT_CODE=$EXIT_CODE" >> ' + logFile + '; ' +
      'bash ' + callbackScript + ' ' + task.id + ' ' + execution.id + ' $EXIT_CODE ' + logFile
  ], { timeout: 10000 }, (error) => {
    if (error) {
      log('Failed to start coco:', error.message);
      handleExecutionComplete(task.id, execution.id, false, { error: 'Coco start failed: ' + error.message });
      return;
    }
    log('Coco started in screen:', sessionName);
    
    // 更新 execution.screen
    const q = readTaskQueue();
    const t = getTaskState(q, task.id);
    if (t) {
      const execs = getExecutions(t);
      const e = execs && execs.find(ex => ex.id === execution.id);
      if (e) {
        e.screen = sessionName;
        if (!t.executions) t.executions = execs;
        writeTaskQueue(q);
      }
    }
  });
}

// Wake CEO (通知 Kola/Opus 手动处理)
function startWakeCeo(task, execution, taskDescription) {
  log('Waking CEO for task:', task.id, 'type:', execution.type);
  
  // 记录 prompt
  {
    const q = readTaskQueue();
    const t = getTaskState(q, task.id);
    if (t) {
      const execs = getExecutions(t);
      const e = execs && execs.find(ex => ex.id === execution.id);
      if (e) {
        e.prompt = taskDescription;
        e.started_at = new Date().toISOString();
        if (!t.executions) t.executions = execs;
        writeTaskQueue(q);
      }
    }
  }
  
  const msg = '📋 新任务需要处理:\n' +
    '任务: ' + task.name + '\n' +
    '类型: ' + (task.type || 'unknown') + '\n' +
    '描述: ' + taskDescription + '\n\n' +
    '👉 Task ID: ' + task.id + ' / Execution: ' + execution.id;
  
  try {
    execFileSync('bash', [WAKE_CEO_SH_PATH, msg], { timeout: 30000 });
    log('CEO notified for task:', task.id);
  } catch (e) {
    log('Failed to wake CEO:', e.message);
  }
}

// Script 执行 (verify.sh 等)
function startScript(task, execution) {
  const execType = (execution.type || '').toLowerCase();
  
  if (execType === 'auto-verify') {
    log('Starting auto-verify for task:', task.id);
    triggerAutoVerify(task.id);
    return;
  }
  
  log('Unknown script type:', execType, 'for task:', task.id);
}

// OpenSpec-bg 启动 (原逻辑)
function startOpenSpec(task, execution, taskDescription) {
  const model = execution.model || 'glm-5';
  
  execFile('bash', [
    RUN_SH_PATH,
    'run-direct',
    '--project', WORKSPACE_PATH,
    '--task', taskDescription,
    '--model', model
  ], (error, stdout, stderr) => {
    if (error) {
      log('Failed to start openspec:', error.message);
      handleExecutionComplete(task.id, execution.id, false, { error: 'OpenSpec start failed: ' + error.message });
      return;
    }
    
    const lines = stdout.split('\n');
    let session = null;
    for (const line of lines) {
      if (line.startsWith('SESSION=')) {
        session = line.split('=')[1];
      }
    }
    
    if (session) {
      const q = readTaskQueue();
      const t = getTaskState(q, task.id);
      if (t) {
        const execs = getExecutions(t);
        const e = execs && execs.find(ex => ex.id === execution.id);
        if (e) {
          e.screen = session;
          if (!t.executions) t.executions = execs;
          writeTaskQueue(q);
          log('OpenSpec execution started in session:', session);
        }
      }
    }
  });
}

// L1 调度：返回下一个可执行的大任务
function getNextL1Task() {
  const queue = readTaskQueue();
  const maxConcurrent = queue.config?.maxConcurrent || 2;

  // 检查降级恢复
  checkThrottleRecovery(queue);

  // 检查当前执行数
  const executingCount = countExecutingTasks(queue);
  if (executingCount >= maxConcurrent) {
    log('Max concurrent reached:', executingCount, '/', maxConcurrent);
    return null;
  }

  // 过滤符合条件的任务
  const candidates = queue.tasks.filter(task => {
    // 必须是 REGISTERED 状态
    if (task.state !== 'REGISTERED') return false;

    // 不能是 BLOCKED
    if (task.blocked_by || task.blocked_reason) return false;

    // 依赖必须满足
    if (!areDependenciesMet(queue, task)) return false;

    return true;
  });

  if (candidates.length === 0) {
    log('No eligible L1 tasks found');
    return null;
  }

  // 按 priority 排序（数字小的优先）
  candidates.sort((a, b) => (a.priority || 100) - (b.priority || 100));

  log('Found', candidates.length, 'eligible tasks, selecting:', candidates[0].id);
  return candidates[0];
}

// L2 调度：返回某大任务内下一个可执行的 execution
function getNextExecution(taskId) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);

  if (!task) {
    log('Task not found:', taskId);
    return null;
  }

  const executions = getExecutions(task);
  if (!executions || executions.length === 0) {
    log('No executions in task:', taskId);
    return null;
  }

  // 过滤符合条件的 execution
  const candidates = executions.filter(execution => {
    // 必须是 pending 状态
    if (execution.state !== 'pending') return false;

    // 依赖必须满足
    if (!areExecutionDependenciesMet(executions, execution)) return false;

    return true;
  });

  if (candidates.length === 0) {
    log('No eligible executions in task:', taskId);
    return null;
  }

  // 按 order 排序
  candidates.sort((a, b) => (a.order || 0) - (b.order || 0));

  log('Found', candidates.length, 'eligible executions, selecting:', candidates[0].id);
  return candidates[0];
}

// 从 proposal 读取 execution 内容
function getExecutionDescription(task, execution) {
  // 尝试读取 proposal 文件
  if (task.proposal) {
    const proposalPath = path.join(WORKSPACE_PATH, task.proposal);
    try {
      if (fs.existsSync(proposalPath)) {
        const content = fs.readFileSync(proposalPath, 'utf-8');
        // 尝试匹配 execution 对应的部分
        const execRegex = new RegExp('##\\s*' + (execution.description || execution.name || execution.id) + '[\\s\\S]*?(?=##|$)', 'i');
        const match = content.match(execRegex);
        if (match) {
          return match[0].trim();
        }
      }
    } catch (e) {
      log('Error reading proposal:', e.message);
    }
  }

  // 返回基本的 execution 描述
  return 'Execution: ' + (execution.description || execution.name || execution.id) + '\nTask: ' + (task.name || task.title) + '\nTask ID: ' + task.id + '\nExecution ID: ' + execution.id;
}

// 启动一个 execution
function startExecution(taskId, executionId) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);

  if (!task) {
    log('Task not found:', taskId);
    return { success: false, error: 'Task not found' };
  }

  const executions = getExecutions(task);
  const execution = executions && executions.find(e => e.id === executionId);
  if (!execution) {
    log('Execution not found:', executionId);
    return { success: false, error: 'Execution not found' };
  }

  // 检查并发池容量
  if (!hasPoolCapacity(queue, execution.executor)) {
    log('No capacity in pool for executor:', execution.executor);
    return { success: false, error: 'Pool capacity exceeded for ' + execution.executor };
  }

  // 更新 execution 状态
  execution.state = 'running';
  execution.started_at = new Date().toISOString();

  // 确保数组存在（向后兼容）
  if (!task.executions) {
    task.executions = task.phases || [];
    delete task.phases;
  }

  // 更新大任务状态
  if (task.state === 'REGISTERED') {
    task.state = 'EXECUTING';
    task.started_at = new Date().toISOString();
  }

  // 写入队列
  if (!writeTaskQueue(queue)) {
    return { success: false, error: 'Failed to write queue' };
  }

  // 准备任务描述
  const taskDescription = getExecutionDescription(task, execution);
  const executorType = (execution.executor || 'openspec').toLowerCase();

  log('Starting execution:', taskId + '/' + executionId, 'executor:', executorType, 'type:', execution.type);

  // 根据 executor 类型分发
  switch (executorType) {
    case 'coco':
      startCoco(task, execution, taskDescription);
      break;
    case 'wake-ceo':
    case 'opus':
      startWakeCeo(task, execution, taskDescription);
      break;
    case 'script':
      startScript(task, execution);
      break;
    case 'openspec':
    case 'glm5-agent':
    case 'claude-code':
    default:
      startOpenSpec(task, execution, taskDescription);
      break;
  }

  return { success: true, executor: executorType };
}

// 处理 execution 完成事件
function handleExecutionComplete(taskId, executionId, success, resultData) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);

  if (!task) {
    log('Task not found:', taskId);
    return { success: false, error: 'Task not found' };
  }

  const executions = getExecutions(task);
  const execution = executions && executions.find(e => e.id === executionId);
  if (!execution) {
    log('Execution not found:', executionId);
    return { success: false, error: 'Execution not found' };
  }

  // 更新 execution 状态
  execution.state = success ? 'completed' : 'failed';
  execution.finished_at = new Date().toISOString();
  execution.screen = null; // 清除 screen 引用

  // 如果有额外数据，更新
  if (resultData) {
    if (resultData.duration_ms) execution.duration_ms = resultData.duration_ms;
    if (resultData.cost_usd) execution.cost_usd = resultData.cost_usd;
    if (resultData.turns) execution.turns = resultData.turns;
    if (resultData.exit_code !== undefined) execution.exit_code = resultData.exit_code;
    if (resultData.error) execution.error = resultData.error;
    if (resultData.steps) execution.steps = resultData.steps;
  }

  log('Execution', taskId + '/' + executionId, 'completed:', success ? 'completed' : 'failed');

  // ========== 统一完成协议：写 task-done JSON ==========
  writeTaskDoneJson(taskId, executionId, execution, success, resultData);

  // 确保写入到正确的字段
  if (!task.executions) {
    task.executions = executions;
    delete task.phases;
  }

  if (!success) {
    // 处理失败
    writeTaskQueue(queue);
    return handleExecutionFailed(taskId, executionId, resultData?.error || 'Unknown error');
  }

  // ========================================
  // 新工作流：根据 execution.type 决定下一步
  // ========================================
  const execType = execution.type || 'coding'; // 默认是编码类型

  if (execType === 'proposal') {
    // L2-1 完成：方案生成完成
    writeTaskQueue(queue);
    // 检查 proposal 是否有 verify 块
    const proposalPath = path.join(PROPOSALS_DIR, taskId + '.md');
    if (fs.existsSync(proposalPath)) {
      const content = fs.readFileSync(proposalPath, 'utf-8');
      if (/^verify:/m.test(content)) {
        // Proposal 完整，改为 PENDING_PROPOSAL_REVIEW
        if (!task.transitions) task.transitions = [];
        task.state = 'PENDING_PROPOSAL_REVIEW';
        task.transitions.push({
          from: 'PROPOSED',
          to: 'PENDING_PROPOSAL_REVIEW',
          at: new Date().toISOString()
        });
        writeTaskQueue(queue);
        sendApprovalRequest(task);
        return { success: true, action: 'proposal-complete' };
      }
    }
    // 缺少 verify 块，继续生成
    return { success: true, action: 'proposal-needs-verify' };
  }

  if (execType === 'auto-verify') {
    // L2-3 完成：自动验证完成（通常不在这里处理，由 triggerAutoVerify 回调处理）
    writeTaskQueue(queue);
    return { success: true, action: 'auto-verify-complete' };
  }

  if (execType === 'screenshot-verify') {
    // L2-4 完成：截图验证完成（通常不在这里处理，由 triggerScreenshotVerify 回调处理）
    writeTaskQueue(queue);
    return { success: true, action: 'screenshot-verify-complete' };
  }

  // ========================================
  // 默认：L2-2 编码类型
  // ========================================

  // 检查是否所有 execution 都完成
  const allExecutionsDone = executions.every(e =>
    e.state === 'completed' || e.state === 'done' || e.state === 'verified'
  );

  if (allExecutionsDone) {
    task.state = 'CODE_DONE';
    task.finished_at = new Date().toISOString();
    log('Task', taskId, 'all executions done, state -> CODE_DONE');

    writeTaskQueue(queue);

    // ========================================
    // 新工作流：L2-2 完成后自动触发 L2-3
    // ========================================
    triggerAutoVerify(taskId);
  } else {
    // 尝试启动下一个 execution
    writeTaskQueue(queue);
    const nextExecution = getNextExecution(taskId);
    if (nextExecution) {
      log('Starting next execution:', nextExecution.id);
      startExecution(taskId, nextExecution.id);
    }
    return { success: true, nextExecution: nextExecution ? nextExecution.id : null };
  }

  return { success: true };
}

// 处理 execution 失败事件
function handleExecutionFailed(taskId, executionId, errorMessage) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);

  if (!task) {
    log('Task not found:', taskId);
    return { success: false, error: 'Task not found' };
  }

  const executions = getExecutions(task);
  const execution = executions && executions.find(e => e.id === executionId);
  if (!execution) {
    log('Execution not found:', executionId);
    return { success: false, error: 'Execution not found' };
  }

  // 更新 execution 状态
  execution.state = 'failed';
  execution.error = errorMessage;
  execution.finished_at = new Date().toISOString();

  const maxRetries = queue.config?.maxRetries || 3;
  const retryCount = execution.retry_count || 0;

  if (retryCount < maxRetries) {
    // 创建重试 execution
    const retryExecution = {
      ...execution,
      id: execution.id + '-retry-' + (retryCount + 1),
      state: 'pending',
      retry_of: execution.id,
      retry_count: retryCount + 1,
      started_at: null,
      finished_at: null,
      screen: null,
      error: null,
      duration_ms: null,
      cost_usd: null,
      turns: null
    };

    // 确保有 executions 数组
    if (!task.executions) {
      task.executions = executions;
      delete task.phases;
    }
    task.executions.push(retryExecution);
    writeTaskQueue(queue);

    log('Created retry execution:', retryExecution.id, 'for', executionId);

    // 自动启动重试
    startExecution(taskId, retryExecution.id);
    return { success: true, retried: true, retryExecution: retryExecution.id };
  } else {
    // 超过重试次数，标记任务 BLOCKED
    task.state = 'BLOCKED';
    task.blocked_reason = 'Execution ' + executionId + ' failed after ' + maxRetries + ' retries: ' + errorMessage;
    task.blocked_at = new Date().toISOString();

    writeTaskQueue(queue);
    log('Task', taskId, 'BLOCKED after', maxRetries, 'retries');

    // 通知 CEO
    notifyCEO(taskId, 'BLOCKED', { execution: executionId, error: errorMessage, retries: maxRetries });

    return { success: true, blocked: true };
  }
}

// 触发验证
function triggerVerify(queue, task) {
  log('Triggering verify for task:', task.id);

  execFile('bash', [VERIFY_SH_PATH, task.id], (error, stdout, stderr) => {
    const resultPath = '/tmp/verify-results/' + task.id + '/result.json';
    let verifyResult = {
      pass: false,
      needs_manual: false,
      needs_browser: false,
      total: 0,
      passed: 0,
      failed: 0
    };

    // 尝试读取 result.json
    try {
      if (fs.existsSync(resultPath)) {
        const resultContent = fs.readFileSync(resultPath, 'utf-8');
        verifyResult = JSON.parse(resultContent);
        log('Verify result loaded from', resultPath, ':', JSON.stringify(verifyResult));
      }
    } catch (e) {
      log('Failed to read verify result:', e.message);
    }

    // 根据结果处理
    if (verifyResult.needs_manual || verifyResult.needs_browser) {
      handleVerifyResult(task.id, 'PENDING_REVIEW', verifyResult);
    } else if (verifyResult.pass) {
      handleVerifyResult(task.id, 'VERIFIED', verifyResult);
    } else {
      handleVerifyResult(task.id, 'VERIFY_FAILED', verifyResult);
    }
  });
}

// 处理验证结果
// status: 'VERIFIED' | 'VERIFY_FAILED' | 'PENDING_REVIEW'
function handleVerifyResult(taskId, status, verifyResult) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);

  if (!task) return;

  if (status === 'VERIFIED') {
    task.state = 'VERIFIED';
    task.verify_result = verifyResult;
    log('Task', taskId, 'verified');

    // 如果不需要部署，直接 NOTIFIED
    if (!task.needs_deploy) {
      task.state = 'NOTIFIED';
      task.notified_at = new Date().toISOString();
      log('Task', taskId, '-> NOTIFIED (no deploy needed)');

      // 触发 L1 调度下一个任务
      writeTaskQueue(queue);
      scheduleNext();
      return;
    }

    // 需要部署的任务暂时停留在 VERIFIED
    writeTaskQueue(queue);
  } else if (status === 'PENDING_REVIEW') {
    // 需要人工验收
    task.state = 'PENDING_REVIEW';
    task.verify_result = verifyResult;
    task.pending_review_at = new Date().toISOString();
    log('Task', taskId, 'pending review (needs manual/browser verification)');

    // 通知 CEO
    notifyCEO(taskId, 'PENDING_REVIEW', verifyResult);
    writeTaskQueue(queue);
  } else {
    // 验证失败
    task.state = 'VERIFY_FAILED';
    task.verify_result = verifyResult;
    task.verify_failed_at = new Date().toISOString();
    log('Task', taskId, 'verify failed:', verifyResult.failed, 'checks failed');

    // 通知 CEO
    notifyCEO(taskId, 'VERIFY_FAILED', verifyResult);
    writeTaskQueue(queue);
  }
}

// 通知 CEO
function notifyCEO(taskId, status, verifyResult) {
  const notifyShPath = path.join(WORKSPACE_PATH, 'scripts/notify.sh');

  // 尝试调用通知脚本
  try {
    if (fs.existsSync(notifyShPath)) {
      execFileSync('bash', [notifyShPath, taskId, status, JSON.stringify(verifyResult)]);
      log('CEO notified for task', taskId, 'status:', status);
    } else {
      log('notify.sh not found, skipping CEO notification');
    }
  } catch (e) {
    log('Failed to notify CEO:', e.message);
  }
}

// ========================================
// 新工作流：L2-1 → 确认 → L2-2 → L2-3 → L2-4
// ========================================

/**
 * 触发 L2-3 自动验证
 * 当 L2-2 编码完成后自动调用
 */
function triggerAutoVerify(taskId) {
  log('Triggering L2-3 auto-verify for task:', taskId);

  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);
  if (!task) {
    log('Task not found for auto-verify:', taskId);
    return { success: false, error: 'Task not found' };
  }

  // 更新状态为 AUTO_VERIFYING
  task.state = 'AUTO_VERIFYING';
  if (!task.transitions) task.transitions = [];
  task.transitions.push({
    from: 'EXECUTING',
    to: 'AUTO_VERIFYING',
    at: new Date().toISOString()
  });
  writeTaskQueue(queue);

  // 调用 verify-runner.sh
  execFile('bash', [VERIFY_RUNNER_SH_PATH, taskId], (error, stdout, stderr) => {
    if (error) {
      log('L2-3 auto-verify failed for', taskId + ':', error.message);
      handleAutoVerifyComplete(taskId, false, { error: error.message });
      return;
    }

    log('L2-3 auto-verify completed for', taskId);

    // 读取验证结果
    const resultPath = '/tmp/verify-results/' + taskId + '/result.json';
    let verifyResult = { pass: false, checks: [] };
    try {
      if (fs.existsSync(resultPath)) {
        verifyResult = JSON.parse(fs.readFileSync(resultPath, 'utf-8'));
      }
    } catch (e) {
      log('Failed to read verify result:', e.message);
    }

    handleAutoVerifyComplete(taskId, verifyResult.pass, verifyResult);
  });

  return { success: true, action: 'auto-verify-triggered' };
}

/**
 * 处理 L2-3 自动验证完成
 */
function handleAutoVerifyComplete(taskId, success, verifyResult) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);
  if (!task) return { success: false, error: 'Task not found' };

  if (!task.transitions) task.transitions = [];

  if (success) {
    // L2-3 通过，进入 MANUAL_VERIFYING 等待 L2-4
    task.state = 'MANUAL_VERIFYING';
    task.transitions.push({
      from: 'AUTO_VERIFYING',
      to: 'MANUAL_VERIFYING',
      at: new Date().toISOString(),
      evidence: JSON.stringify(verifyResult)
    });
    task.verify_result = verifyResult;
    writeTaskQueue(queue);

    log('Task', taskId, 'L2-3 passed, state -> MANUAL_VERIFYING');

    // 自动触发 L2-4 截图验证
    triggerScreenshotVerify(taskId);
  } else {
    // L2-3 失败，进入 VERIFY_FAILED
    task.state = 'VERIFY_FAILED';
    task.transitions.push({
      from: 'AUTO_VERIFYING',
      to: 'VERIFY_FAILED',
      at: new Date().toISOString(),
      evidence: JSON.stringify(verifyResult)
    });
    task.verify_result = verifyResult;
    writeTaskQueue(queue);

    log('Task', taskId, 'L2-3 failed, state -> VERIFY_FAILED');
    notifyCEO(taskId, 'VERIFY_FAILED', verifyResult);
  }

  return { success: true, state: task.state };
}

/**
 * 触发 L2-4 截图验证（通过 wake-ceo 唤醒 Opus）
 */
function triggerScreenshotVerify(taskId) {
  log('Triggering L2-4 screenshot-verify for task:', taskId);

  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);
  if (!task) return { success: false, error: 'Task not found' };

  // 调用 screenshot-verify.sh
  execFile('bash', [SCREENSHOT_VERIFY_SH_PATH, taskId], (error, stdout, stderr) => {
    if (error) {
      log('L2-4 screenshot-verify failed for', taskId + ':', error.message);
      // 即使失败也标记为 PENDING_FINAL_REVIEW，让搞钱大王人工确认
      handleScreenshotVerifyComplete(taskId, false, { error: error.message });
      return;
    }

    log('L2-4 screenshot-verify completed for', taskId);
    handleScreenshotVerifyComplete(taskId, true, { screenshot: true });
  });

  return { success: true, action: 'screenshot-verify-triggered' };
}

/**
 * 处理 L2-4 截图验证完成
 */
function handleScreenshotVerifyComplete(taskId, success, result) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);
  if (!task) return { success: false, error: 'Task not found' };

  if (!task.transitions) task.transitions = [];

  // 无论成功失败，都进入 PENDING_FINAL_REVIEW 等待搞钱大王确认
  task.state = 'PENDING_FINAL_REVIEW';
  task.transitions.push({
    from: 'MANUAL_VERIFYING',
    to: 'PENDING_FINAL_REVIEW',
    at: new Date().toISOString(),
    evidence: JSON.stringify(result)
  });
  task.screenshot_result = result;
  writeTaskQueue(queue);

  log('Task', taskId, 'L2-4 done, state -> PENDING_FINAL_REVIEW');

  // 通知搞钱大王最终确认
  sendFinalReviewRequest(task);

  return { success: true, state: task.state };
}

/**
 * 发送最终确认请求给搞钱大王
 */
function sendFinalReviewRequest(task) {
  const proposalPath = path.join(PROPOSALS_DIR, task.id + '.md');

  let summary = '任务: ' + task.name;
  if (task.verify_result) {
    const passed = task.verify_result.checks ? task.verify_result.checks.filter(c => c.pass).length : 0;
    const total = task.verify_result.checks ? task.verify_result.checks.length : 0;
    summary += '\n验收结果: ' + passed + '/' + total + ' 通过';
  }

  const msg = '🎉 任务待最终确认: ' + task.id + '\n\n' + summary + '\n\n' +
    '👉 调用 /approve-final 确认完成\n' +
    '👉 调用 /reject 返回修复\n' +
    '🔗 Task ID: ' + task.id;

  try {
    execFileSync('bash', [NOTIFY_SH_PATH, msg, '--dm']);
    log('Final review request sent for task:', task.id);
  } catch (e) {
    log('Failed to send final review request:', e.message);
  }
}

/**
 * 处理最终确认 (搞钱大王 approve)
 */
function handleFinalApprove(taskId) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);
  if (!task) return { success: false, error: 'Task not found' };

  if (task.state !== 'PENDING_FINAL_REVIEW') {
    return { success: false, error: 'Task not in PENDING_FINAL_REVIEW state' };
  }

  if (!task.transitions) task.transitions = [];

  task.state = 'COMPLETED';
  task.finished_at = new Date().toISOString();
  task.transitions.push({
    from: 'PENDING_FINAL_REVIEW',
    to: 'COMPLETED',
    at: new Date().toISOString(),
    evidence: 'final-approved'
  });
  writeTaskQueue(queue);

  log('Task', taskId, 'finally approved -> COMPLETED');

  // 通知完成
  const msg = '✅ 任务完成: ' + task.name + '\nID: ' + taskId;
  try {
    execFileSync('bash', [NOTIFY_SH_PATH, msg]);
  } catch (e) {
    log('Failed to send completion notification:', e.message);
  }

  return { success: true, state: 'COMPLETED' };
}

// 处理卡点
function handleBlock(taskId, reason) {
  const queue = readTaskQueue();
  const task = getTaskState(queue, taskId);

  if (!task) {
    log('Task not found:', taskId);
    return { success: false, error: 'Task not found' };
  }

  task.state = 'BLOCKED';
  task.blocked_reason = reason || 'manual_block';
  task.blocked_at = new Date().toISOString();

  log('Task', taskId, 'blocked:', reason);
  writeTaskQueue(queue);

  return { success: true };
}

// 获取队列状态摘要
function getQueueSummary() {
  const queue = readTaskQueue();

  // 检查降级恢复
  checkThrottleRecovery(queue);

  const summary = {
    total: queue.tasks.length,
    byState: {},
    executing: [],
    blocked: [],
    proposed: [],
    pendingApproval: [],
    eligible: [],
    running_cc: getRunningCount(queue, 'cc'),
    running_agent: getRunningCount(queue, 'agent'),
    throttle_status: getThrottleStatus()
  };

  for (const task of queue.tasks) {
    // 统计各状态数量
    if (!summary.byState[task.state]) {
      summary.byState[task.state] = 0;
    }
    summary.byState[task.state]++;

    // 执行中的任务
    if (task.state === 'EXECUTING') {
      const executions = getExecutions(task);
      const runningExecutions = executions.filter(e => e.state === 'running');
      summary.executing.push({
        id: task.id,
        name: task.name,
        executions: executions.length,
        runningExecutions: runningExecutions.length,
        runningExecutionIds: runningExecutions.map(e => e.id),
      });
    }

    // 被阻塞的任务
    if (task.state === 'BLOCKED') {
      summary.blocked.push({
        id: task.id,
        name: task.name,
        reason: task.blocked_reason,
      });
    }

    // PROPOSED 状态的任务
    if (task.state === 'PROPOSED') {
      summary.proposed.push({
        id: task.id,
        name: task.name,
      });
    }

    // PENDING_APPROVAL 状态的任务
    if (task.state === 'PENDING_APPROVAL') {
      summary.pendingApproval.push({
        id: task.id,
        name: task.name,
      });
    }
  }

  // 可执行的任务
  const nextTask = getNextL1Task();
  if (nextTask) {
    const executions = getExecutions(nextTask);
    summary.eligible.push({
      id: nextTask.id,
      name: nextTask.name,
      priority: nextTask.priority,
      executions: executions.length,
    });
  }

  return summary;
}

// 触发一次调度
function scheduleNext() {
  log('Triggering schedule...');

  const queue = readTaskQueue();

  // 检查降级恢复
  checkThrottleRecovery(queue);

  // ========================================
  // 新工作流：处理各种中间状态
  // ========================================

  // 1. 检查 AUTO_VERIFYING 任务（等待 L2-3 完成）
  const autoVerifyingTasks = queue.tasks.filter(t => t.state === 'AUTO_VERIFYING');
  if (autoVerifyingTasks.length > 0) {
    log('AUTO_VERIFYING tasks:', autoVerifyingTasks.map(t => t.id).join(', '));
    // L2-3 是异步执行的，等待回调
    return { status: 'waiting', state: 'AUTO_VERIFYING', count: autoVerifyingTasks.length };
  }

  // 2. 检查 MANUAL_VERIFYING 任务（需要触发 L2-4）
  const manualVerifyingTasks = queue.tasks.filter(t => t.state === 'MANUAL_VERIFYING');
  for (const task of manualVerifyingTasks) {
    log('Triggering L2-4 for MANUAL_VERIFYING task:', task.id);
    triggerScreenshotVerify(task.id);
    return { status: 'triggered', action: 'L2-4', task: task.id };
  }

  // 3. 检查 PENDING_PROPOSAL_REVIEW 任务（等待搞钱大王确认）
  const pendingProposalReviewTasks = queue.tasks.filter(t => t.state === 'PENDING_PROPOSAL_REVIEW');
  if (pendingProposalReviewTasks.length > 0) {
    log('PENDING_PROPOSAL_REVIEW tasks:', pendingProposalReviewTasks.map(t => t.id).join(', '));
    return { status: 'waiting', state: 'PENDING_PROPOSAL_REVIEW', count: pendingProposalReviewTasks.length };
  }

  // 4. 检查 PENDING_FINAL_REVIEW 任务（等待搞钱大王最终确认）
  const pendingFinalReviewTasks = queue.tasks.filter(t => t.state === 'PENDING_FINAL_REVIEW');
  if (pendingFinalReviewTasks.length > 0) {
    log('PENDING_FINAL_REVIEW tasks:', pendingFinalReviewTasks.map(t => t.id).join(', '));
    return { status: 'waiting', state: 'PENDING_FINAL_REVIEW', count: pendingFinalReviewTasks.length };
  }

  // ========================================
  // 原有逻辑：处理 PROPOSED 和 REGISTERED 任务
  // ========================================

  // 先检查 PROPOSED 任务（优先处理 proposal 生成）
  const proposedResult = processProposedTasks();
  if (proposedResult) {
    log('Processing PROPOSED task:', proposedResult);
    // 有 PROPOSED 任务正在处理，等待完成后再调度执行
    return proposedResult;
  }

  // 再检查 L1 任务
  const nextTask = getNextL1Task();
  if (!nextTask) {
    log('No eligible tasks to schedule');
    return null;
  }

  // 检查是否有 executions，没有则根据 type 自动创建
  let executions = getExecutions(nextTask);
  if (!executions || executions.length === 0) {
    log('Task', nextTask.id, 'has no executions, auto-creating by type:', nextTask.type);
    const q = readTaskQueue();
    const task = getTaskState(q, nextTask.id);
    if (task) {
      task.executions = createExecutionsForTask(task);
      task.state = 'EXECUTING';
      task.started_at = new Date().toISOString();
      writeTaskQueue(q);
      log('Created', task.executions.length, 'executions for task', task.id);
      // 启动第一个 execution
      const firstExec = task.executions[0];
      if (firstExec) {
        startExecution(task.id, firstExec.id);
      }
    }
    return nextTask;
  }

  // 获取第一个可执行的 execution
  const nextExecution = getNextExecution(nextTask.id);
  if (!nextExecution) {
    log('No eligible executions for task', nextTask.id);
    return null;
  }

  // 检查并发池容量
  if (!hasPoolCapacity(q || readTaskQueue(), nextExecution.executor)) {
    log('No capacity for executor:', nextExecution.executor);
    return null;
  }

  // 启动 execution
  startExecution(nextTask.id, nextExecution.id);

  return { task: nextTask.id, execution: nextExecution.id };
}

// 从 session 名匹配到 task_id + execution_id
function findTaskBySession(sessionName) {
  const queue = readTaskQueue();

  for (const task of queue.tasks) {
    const executions = getExecutions(task);
    if (!executions) continue;

    for (const execution of executions) {
      if (execution.screen === sessionName) {
        return { taskId: task.id, executionId: execution.id, task, execution };
      }
    }
  }

  return null;
}

// 导出旧名称的别名（向后兼容）
const getNextL2Phase = getNextExecution;
const startPhase = startExecution;
const handlePhaseComplete = function(taskId, phaseId, success, resultData) {
  return handleExecutionComplete(taskId, phaseId, success, resultData);
};

module.exports = {
  // L1 调度：返回下一个可执行的大任务
  getNextL1Task,

  // L2 调度：返回某大任务内下一个可执行的 execution
  getNextExecution,
  getNextL2Phase, // 别名（向后兼容）

  // 启动一个 execution
  startExecution,
  startPhase, // 别名（向后兼容）

  // 处理 execution 完成事件
  handleExecutionComplete,
  handleExecutionFailed,
  handlePhaseComplete, // 别名（向后兼容）

  // 处理卡点
  handleBlock,

  // 获取队列状态摘要
  getQueueSummary,

  // 触发一次调度
  scheduleNext,

  // 从 session 查找任务
  findTaskBySession,

  // 更新任务状态
  updateTaskState,

  // 处理 PROPOSED 任务
  processProposedTasks,

  // 并发控制
  getRunningCount,
  hasPoolCapacity,
  getThrottleStatus,
  onExecutionTimeout,

  // ========================================
  // 新工作流函数
  // ========================================
  triggerAutoVerify,
  handleAutoVerifyComplete,
  triggerScreenshotVerify,
  handleScreenshotVerifyComplete,
  handleFinalApprove,
  sendFinalReviewRequest,
};
