# 修复各页面数据显示

## 背景
前端已迁移到 ConsoleProvider，用 `command('main', method, params)` 通过 Hub 调 Gateway RPC。
各页面能调通 RPC，但返回数据的字段映射没做对，导致显示空。

## 关键：command 的用法
```tsx
const { connected, command } = useConsole();
// 调用方式：
const result = await command('main', 'cron.list', { includeDisabled: true });
// result 就是 Gateway 返回的 payload
```

## 各页面修复方案

---

### 1. Cron 任务页 (`src/app/crons/page.tsx`)

**Gateway RPC**: `cron.list` → `{ jobs: [...] }`
**当前问题**: 页面可能没有正确调用或解析返回数据

每个 job 的结构:
```json
{
  "id": "xxx",
  "name": "my-cron",
  "enabled": true,
  "schedule": { "kind": "every", "everyMs": 60000 },
  "payload": { "kind": "systemEvent", "text": "..." },
  "sessionTarget": "main",
  "state": { "nextRunAtMs": 1772106570668 }
}
```

**修复**:
1. 用 `command('main', 'cron.list', { includeDisabled: true })` 获取数据
2. 解析 `result.jobs` 数组
3. 映射字段到 UI（id, name, enabled, schedule.kind, schedule.everyMs/expr, payload.kind, state.nextRunAtMs）
4. 统计：总数、已启用、已禁用
5. 历史运行记录用 `command('main', 'cron.runs', { jobId })` 获取

---

### 2. Skills 页 (`src/app/skills/page.tsx`)

**Gateway RPC**: `skills.status` → `{ workspaceDir, managedSkillsDir, skills: [...] }`
**当前问题**: 返回了 69 个 skills 但分类显示为 0

每个 skill 的结构:
```json
{
  "name": "feishu-doc",
  "description": "...",
  "source": "openclaw-extra",
  "bundled": false,
  "filePath": "/root/.openclaw/extensions/feishu/skills/feishu-doc/SKILL.md",
  "baseDir": "...",
  "skillKey": "feishu-doc",
  "always": false,
  "disabled": false,
  "eligible": true,
  "missing": { "bins": [], "anyBins": [], "env": [], "config": [], "os": [] }
}
```

**修复**:
1. 用 `command('main', 'skills.status', {})` 获取
2. `result.skills` 是完整列表
3. **自定义 Skills**: `skill.source === 'workspace'` 或 `skill.filePath` 包含 `workspace/skills`
4. **内置 Skills**: `skill.bundled === true` 或 `skill.source` 包含 `bundled`/`builtin`
5. **扩展 Skills**: 其他 (如 `source === 'openclaw-extra'`)
6. 活跃 = `!skill.disabled && skill.eligible`

---

### 3. 日志页 (`src/app/logs/page.tsx`)

**Gateway RPC**: `logs.tail` → `{ file, cursor, size, lines: [...] }`
**当前问题**: 显示 Disconnected，没有日志

每行 line 是 JSON 字符串，解析后含:
```json
{
  "0": "日志内容文本",
  "_meta": {
    "date": "2026-02-26T13:33:09.240Z",
    "logLevelName": "ERROR",
    "path": { "fileName": "exec-B52LZOrO.js" }
  }
}
```

**修复**:
1. 初始加载: `command('main', 'logs.tail', { limit: 100 })` 
2. `result.lines` 是日志行数组（每行是 JSON 字符串）
3. 解析每行 JSON，提取 `_meta.date`, `_meta.logLevelName`, `"0"` (内容)
4. 用 `result.cursor` 做增量拉取: `command('main', 'logs.tail', { cursor: lastCursor, limit: 50 })`
5. 每 3-5 秒轮询增量
6. 移除 Disconnected 状态——用 `connected` 判断即可

---

### 4. 聊天页 (`src/app/chat/page.tsx`)

**Gateway RPC**: `sessions.list` → `{ sessions: [...] }`, `chat.history` → `{ messages: [...] }`
**当前问题**: Sessions 列表显示但内容为 "messages" placeholder

Session 结构:
```json
{
  "key": "agent:main:feishu:group:oc_xxx",
  "kind": "group",
  "displayName": "feishu:g-oc_xxx",
  "channel": "feishu",
  "updatedAt": 1772114220657,
  "sessionId": "e2aee71c-...",
  "inputTokens": 27,
  "outputTokens": 2864,
  "totalTokens": 2891
}
```

**修复**:
1. Sessions 列表: `command('main', 'sessions.list', {})` → `result.sessions`
2. 显示 `session.displayName` 或 `session.key`，不是 "messages"
3. 选中 session 后加载历史: `command('main', 'chat.history', { sessionKey: session.key, limit: 50 })`
4. 消息发送: `command('main', 'chat.send', { sessionKey, text })`

---

### 5. Hub 页 (`src/app/hub/page.tsx`)

**当前问题**: 会话/花费/Tokens/Cron 显示 0

**修复**: Hub 页需要自己调用 RPC 获取聚合数据，不能只依赖 `useAgentState`:
1. `command('main', 'sessions.list', {})` → 取 `result.sessions.length` 和 `result.count`
2. `command('main', 'usage.cost', {})` → 取 `result.totals.totalCost`, `result.totals.totalTokens`, `result.daily` 长度
3. `command('main', 'cron.list', { includeDisabled: true })` → 取 `result.jobs.length`
4. `command('main', 'channels.status', {})` → 取通道信息
5. Skills 数据已经有了 (72)，正确

---

### 6. 模型监控页 (`src/app/models/page.tsx`)

**当前问题**: 识别了模型但调用次数/token 全是 0

**`models.list` 只返回模型定义，不含用量！** 用量在 `sessions.list` 里按 session 聚合。

每个 session 有 `inputTokens`, `outputTokens`, `totalTokens`。
模型维度的用量需要按 session 的 `modelProvider`/`model` 聚合。

但 `sessions.list` 的默认模型在 `result.defaults` 里:
```json
{ "modelProvider": "anthropic-oauth-proxy", "model": "claude-opus-4-6" }
```

单个 session 可能有 `modelOverride` 字段。

**修复思路**:
1. 从 `usage.cost` 拿总费用/token（这个有日期维度的数据）
2. 从 `sessions.list` 拿 session 级别 token 统计
3. 把 session 的 token 加总作为主模型的用量
4. `usage.cost.daily` 有日维度数据可以画趋势

---

## 通用修复模式

每个页面的数据获取应遵循统一模式:

```tsx
const { connected, command } = useConsole();
const [data, setData] = useState<any>(null);
const [loading, setLoading] = useState(true);

useEffect(() => {
  if (!connected) return;
  
  async function load() {
    try {
      const result = await command('main', 'the.method', { params });
      setData(result);
    } catch (err) {
      console.error('Failed:', err);
    } finally {
      setLoading(false);
    }
  }
  
  load();
  const timer = setInterval(load, 30000); // 30s 轮询
  return () => clearInterval(timer);
}, [connected, command]);
```

## 验证

1. `npm run build` 通过
2. 每个页面不再显示全 0
3. Cron 页显示至少 0 个任务（当前 cron.list 返回空数组，显示"暂无"即可，不应该是空白）
4. Skills 页分类正确
5. 日志页显示真实日志行
6. Chat 页 sessions 显示真实名字

## 注意
- 不要修改 `server/` `connector/` 目录
- 不要修改 `console-client.ts` `console-provider.tsx`
- agent_id 固定 `'main'`
