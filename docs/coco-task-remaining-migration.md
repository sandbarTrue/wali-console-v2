# 剩余页面迁移：干掉 fetchStats / api.ts，统一用 ConsoleProvider

## 目标

将剩余 4 个还在用 `fetchStats()` / `api.ts` 的页面迁移到 `useConsole()` + `command()`，然后删除旧的 `src/lib/api.ts` 和 `src/data/tasks.ts`。

## 背景

上一轮迁移已经把 useGateway/useHub 的页面迁移完了。但还有 4 个页面直接用 HTTP 请求（fetchStats）从远程 stats.json 拉数据，需要改成走 Hub WebSocket。

## 需要迁移的页面

### 1. `src/app/page.tsx`（总览/首页）

当前：
```tsx
import { fetchStats, connectSSE, StatsData, WaliExecution } from '@/lib/api';
const data = await fetchStats();
```

改为用 `useConsole()` 的 `command()` 获取数据：
```tsx
import { useConsole, useAgentState } from '@/lib/console-provider';
const { command, connected } = useConsole();
const agentState = useAgentState('main');
```

数据映射：
- `data.models` → `command('main', 'usage.status')` 或从 agentState.usage 获取
- `data.sessions` → 从 agentState.sessions 获取
- `data.skills` → 从 agentState.skills 获取
- `data.crons` → 从 agentState.crons 获取
- 如果 command 返回的数据格式不同，做好适配

### 2. `src/app/tasks/page.tsx`（任务看板）

当前：
```tsx
import { fetchStats, fetchTasksOnly, startBackgroundSync, StatsData, BusinessTask, ExecutionDetail, VerifyReport } from '@/lib/api';
const data = await fetchTasksOnly();
const stopSync = startBackgroundSync((newData) => { ... });
```

改为：
```tsx
import { useConsole, useAgentState } from '@/lib/console-provider';
const agentState = useAgentState('main');
```

数据映射：
- `data.wali_status.tasks.tasks` → agentState.tasks
- `data.wali_status.executions` → 可以从 tasks 里获取或用 command 查询
- `data.wali_status.verify_reports` → 同上
- 如果 agentState 里没有 tasks 数据，显示空状态即可（"暂无任务"）
- 删除 startBackgroundSync（Hub 的 WebSocket 是实时推送的，不需要轮询）

### 3. `src/app/verify/page.tsx`（验收报告）

当前：
```tsx
import { fetchStats, StatsData, VerifyReport } from '@/lib/api';
const data = await fetchStats();
```

改为用 agentState 或 command。如果验收报告数据在 agentState 里没有，显示空状态。

### 4. `src/app/subscriptions/page.tsx`（订阅服务）

当前：
```tsx
import { fetchStats, StatsData } from '@/lib/api';
fetchStats().then(data => { ... });
```

这个页面主要展示智谱/Claude 配额信息。改为从 agentState 或 command 获取。如果数据不可用，保留静态默认值或显示"数据源未配置"。

### 5. `src/app/models/page.tsx`（模型监控）

这个页面已经部分迁移（有 useConsole），但还同时引用了 fetchStats。需要：
- 删掉 `import { fetchStats, StatsData } from '@/lib/api'`
- 删掉 fetchStats 相关调用
- 完全用 useConsole/useAgentState 的数据

## 需要清理的组件

### 6. `src/components/AgentStatus.tsx` 和 `src/components/ActiveTasksCard.tsx`

这两个 import 了 `StatsData` 类型。改为用 console-provider 里的类型或内联定义。

## 删除旧文件

迁移完成后删除：
- `src/lib/api.ts` — 旧的 HTTP 数据获取
- `src/lib/transform.ts` — 旧的数据转换（如果没有其他引用）
- `src/data/tasks.ts` — 硬编码任务数据
- `src/data/models.ts` — 硬编码模型数据（如果没有其他引用）
- `src/data/subscriptions.ts` — 硬编码订阅数据（如果没有其他引用）

## 注意事项

1. **不要修改** `server/` 和 `connector/` 目录
2. **不要修改** `src/lib/console-client.ts` 和 `src/lib/console-provider.tsx`
3. 所有 agent_id 固定用 `'main'`
4. 如果某个数据在 agentState 里不存在，显示友好的空状态，不要报错
5. 保持 UI 样式不变，只改数据源
6. 删除旧文件后用 grep 确认没有残留引用

## 验证

1. `grep -rn 'from.*api' src/ --include="*.ts" --include="*.tsx" | grep -v console` 应该无输出
2. `grep -rn 'fetchStats\|fetchTasksOnly\|startBackgroundSync\|REMOTE_API\|junaitools' src/` 应该无输出
3. `npm run build` 通过，无报错
