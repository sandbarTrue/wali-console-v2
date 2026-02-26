# 前端迁移任务：接入 ConsoleProvider

## 背景

wali-console 正在做通信层重构，将 5 个混乱的数据通道替换为统一的 Hub 架构。
后端 Hub 已经完成，Direct 模式已通（Hub→Gateway WS 握手+数据同步均正常）。

现在需要将前端从旧的 Provider 迁移到新的 ConsoleProvider。

## 已完成的新文件

- `src/lib/console-client.ts` — 前端 WS 客户端（连 Hub ws://host:3900/ws/console）
- `src/lib/console-provider.tsx` — React Context + hooks（useConsole, useAgentState, useConsoleStatus, useAgents）

## 需要做的事情

### 1. 修改 layout.tsx

**文件**: `src/app/layout.tsx`

将 `HubProvider` 替换为 `ConsoleProvider`：

```tsx
// 旧：
import { HubProvider } from '@/lib/hub-provider';
// ...
<HubProvider>
  <Sidebar />
  <main>...</main>
</HubProvider>

// 新：
import { ConsoleProvider } from '@/lib/console-provider';
// ...
<ConsoleProvider>
  <Sidebar />
  <main>...</main>
</ConsoleProvider>
```

### 2. 修改首页 page.tsx

**文件**: `src/app/page.tsx`

当前首页同时用了 `useGateway` (gateway-provider) 和 `fetchStats` (api.ts HTTP)。
需要改为用 `useConsole` + `useAgentState` 从 Hub 获取数据。

关键改动：
- 移除 `import { useGateway, useGatewayEvent } from '@/lib/gateway-provider'`
- 改为 `import { useConsole, useAgentState, useConsoleStatus } from '@/lib/console-provider'`
- 用 `useConsole()` 获取 `{ connected, command, query }` 
- 用 `useAgentState('main')` 获取 agent 实时状态（sessions, crons, usage 等）
- 保留 `fetchStats` 作为 fallback（Hub 没连上时仍用旧的 HTTP/SSE）
- **agent_id 固定为 'main'**（console.yaml 里只配了一个 agent）

数据映射关系：
```
AgentState.sessions → sessions 列表
AgentState.crons → cron jobs 列表  
AgentState.usage → usage 数据
AgentState._meta.mode → 'direct'/'push'/'offline'
AgentState._meta.online → boolean
AgentState.agent_status.last_sync → 最后同步时间
```

用 `command('main', 'models.list', {})` 代替 `request('models.list', {})`。
用 `command('main', 'usage.cost', {})` 代替 `request('usage.cost', {})`。

### 3. 修改 Sidebar 组件

**文件**: `src/components/Sidebar.tsx`

如果 Sidebar 用了 `useHub()` 或 `useGateway()`，改为 `useConsoleStatus()` 来显示连接状态。

### 4. 更新 console-client.ts 的默认端口

**文件**: `src/lib/console-client.ts`

`getConsoleClient()` 里的默认 URL 端口是 3000，需要改为 3900（与 console.yaml 一致）：

```ts
// 旧：
|| `ws://${window.location.hostname}:3000/ws/console`

// 新：
|| `ws://${window.location.hostname}:3900/ws/console`
```

### 5. 环境变量

在 `.env.local` 或 `.env` 中添加（如果不存在）：
```
NEXT_PUBLIC_HUB_URL=ws://localhost:3900/ws/console
NEXT_PUBLIC_CONSOLE_TOKEN=console-token-change-me
```

## 不要做的事情

- **不要删除** `gateway-provider.tsx`、`hub-provider.tsx`、`api.ts` 等旧文件（后续单独清理）
- **不要修改** `server/hub/` 下的任何文件（后端已完成）
- **不要修改** `connector/` 下的任何文件
- **不要修改** 其他页面（crons, config, models 等）— 后续再迁移

## 验证方式

1. `npm run build` 无报错
2. `npm run dev` 启动后首页能正常渲染
3. 如果 Hub 在 3900 端口运行中，浏览器控制台应能看到 WS 连接日志

## 技术要点

- 项目使用 Next.js 14 + TailwindCSS + TypeScript
- `ConsoleProvider` 是 client component（'use client'）
- 首页 `page.tsx` 也是 client component
- Hub WS 协议：auth → state.full → state.update / event（见 console-client.ts 实现）
