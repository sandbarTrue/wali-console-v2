# 全量前端迁移：干掉旧 Provider，统一用 ConsoleProvider

## 目标

将所有页面和组件从旧的 `useGateway()`/`useHub()` 迁移到新的 `useConsole()` + `useAgentState()`，然后删除旧的 Provider 文件，layout.tsx 只保留一个 ConsoleProvider。

## 需要迁移的文件清单

### A. 使用 useGateway() 的页面（6个）

这些页面都用了 `const { connected, request } = useGateway()`，需要改为：
```tsx
import { useConsole } from '@/lib/console-provider';
const { connected, command } = useConsole();
```

其中 `request(method, params)` 改为 `command('main', method, params)`。
（'main' 是固定的 agent_id，因为只有一个 agent）

1. **`src/app/skills/page.tsx`**
   - `import { useGateway } from '@/lib/gateway-provider'` → `import { useConsole } from '@/lib/console-provider'`
   - `const { connected, request } = useGateway()` → `const { connected, command } = useConsole()`
   - 所有 `request(method, params)` → `command('main', method, params)`

2. **`src/app/config/page.tsx`** — 同上模式

3. **`src/app/crons/page.tsx`** — 同上模式

4. **`src/app/models/page.tsx`** — 同上模式

5. **`src/app/logs/page.tsx`**
   - 注意：它还用了 `client`：`const { client, connected, request } = useGateway()`
   - 改为 `const { client, connected, command } = useConsole()`
   - `request(...)` → `command('main', ...)`
   - 如果 `client` 是用来做事件订阅的（`client.on(...)`），改为 `client.on(...)` 即可（ConsoleClient 也有 on 方法）

6. **`src/app/chat/page.tsx`**
   - 用了 `useGateway()` 和 `useGatewayEvent()`
   - `const { client, connected, request } = useGateway()` → `const { client, connected, command } = useConsole()`
   - `request(...)` → `command('main', ...)`
   - `useGatewayEvent<ChatPayload>('chat', handleChatEvent)` 需要改用 ConsoleClient 的事件系统：
     ```tsx
     useEffect(() => {
       if (!client) return;
       return client.on('event.main', (evt: any) => {
         if (evt?.event === 'chat') handleChatEvent(evt.payload);
       });
     }, [client]);
     ```

### B. 使用 useHub() 的页面（1个）

7. **`src/app/hub/page.tsx`**
   - `import { useHub } from '@/lib/hub-provider'` → `import { useConsole, useAgentState, useAgents } from '@/lib/console-provider'`
   - `const { instances, snapshot, connected, loading, lastUpdate, error, refresh } = useHub()`
   - 改为用 `useConsole()` + `useAgentState('main')` + `useAgents()`
   - `instances` → `useAgents()` 返回的 agents 列表
   - `snapshot` → `useAgentState('main')` 返回的状态
   - `connected` → `useConsole().connected`
   - `loading` → 可以根据 state === 'connecting' 判断
   - `refresh` → 重新 query：`query('main')`
   - 注意保持 UI 兼容，数据字段名可能不同，做好映射

### C. 使用 useConnectionState() 的组件（1个）

8. **`src/components/ConnectionIndicator.tsx`**
   - `import { useConnectionState } from '@/lib/gateway-provider'` → `import { useConsoleStatus } from '@/lib/console-provider'`
   - `const { state, connected, label, color } = useConnectionState()` → `const { state, connected, label, color } = useConsoleStatus()`
   - 注意 state 值的区别：
     - 旧的有 `'authenticating'` 状态
     - 新的没有 `'authenticating'`，只有 `'disconnected' | 'connecting' | 'connected' | 'reconnecting'`
   - `dotColorClass` 的 `authenticating` case 可以删掉

### D. 清理 layout.tsx

9. **`src/app/layout.tsx`**
   - 删掉 `import { GatewayProvider } from '@/lib/gateway-provider'`
   - 删掉 `import { HubProvider } from '@/lib/hub-provider'`
   - 只保留：
   ```tsx
   import { ConsoleProvider } from '@/lib/console-provider';
   // ...
   <ConsoleProvider>
     <Sidebar />
     <main>...</main>
   </ConsoleProvider>
   ```

### E. 删除旧文件

10. 删除以下文件：
    - `src/lib/gateway-provider.tsx`
    - `src/lib/gateway-client.ts`
    - `src/lib/hub-provider.tsx`
    - `src/lib/hub-api.ts`

## API 映射对照表

| 旧（GatewayProvider） | 新（ConsoleProvider） |
|---|---|
| `useGateway()` | `useConsole()` |
| `const { connected, request } = useGateway()` | `const { connected, command } = useConsole()` |
| `request(method, params)` | `command('main', method, params)` |
| `useGatewayEvent(event, handler)` | `client.on('event.main', handler)` 或在 useEffect 中手动订阅 |
| `useConnectionState()` | `useConsoleStatus()` |
| `useHub()` | `useConsole()` + `useAgentState('main')` + `useAgents()` |
| `client.request(...)` | `command('main', ...)` |
| `client.on(event, handler)` | `client.on(event, handler)` (接口一样) |

## 注意事项

1. **不要修改** `server/` 和 `connector/` 目录
2. **不要修改** `src/lib/console-client.ts` 和 `src/lib/console-provider.tsx`（这两个是新的，已经写好了）
3. 所有 agent_id 固定用 `'main'`
4. 如果某个页面用了 `useGatewayData()` hook，改为在 useEffect 里调用 `command('main', method, params)` 实现相同效果
5. 删除旧文件后，确保没有其他文件 import 它们（用 grep 检查）

## 验证

1. `grep -rn 'gateway-provider\|hub-provider\|hub-api\|gateway-client' src/ --include="*.ts" --include="*.tsx"` 应该无输出
2. `npm run build` 通过，无报错
3. 所有 19 个页面都能编译
