## Context

当前瓦力看板是 Next.js 15 静态导出应用，使用 `fetch('/stats.json')` 获取数据。OpenClaw Gateway 提供 WebSocket API (端口 18789)，支持实时数据推送、聊天、日志等功能。需要将看板改造为实时控制台，直连 Gateway WS API。

**约束:**
- 保持 Next.js 15 App Router + 静态导出 (`output: 'export'`)
- WS 连接在客户端建立（服务端无法使用 WebSocket）
- 不引入额外状态管理库（用 React Context + useReducer）
- 使用 shadcn/ui + Tailwind 保持 UI 一致性

## Goals / Non-Goals

**Goals:**
- 创建可复用的 GatewayClient SDK，封装 WS 连接、认证、RPC、事件订阅
- 提供统一的数据访问层 (GatewayProvider + hooks)
- 改造现有页面使用 WS 实时数据
- 新增 Chat、Logs、Config 页面
- 支持断线自动重连和连接状态指示

**Non-Goals:**
- 不实现服务端渲染数据（保持静态导出）
- 不实现离线缓存或持久化
- 不实现多 Gateway 连接管理
- 不重写现有 UI 组件（复用 shadcn/ui）

## Decisions

### 1. WebSocket 客户端架构

**决策:** 使用原生 WebSocket API + EventEmitter 模式

**备选方案:**
- socket.io-client: 需要服务端支持，Gateway 使用原生 WS
- rxjs: 引入额外复杂度
- 原生 WebSocket: 轻量、无依赖、足够满足需求

**理由:** Gateway 使用原生 WebSocket JSON 文本帧，原生 API 足够且无额外依赖。

### 2. 认证流程

**决策:** 在收到 `connect.challenge` 后发送带 token 的 connect request

**流程:**
1. 连接 WS → 收到 `connect.challenge` event
2. 发送 `{type:"req", method:"connect", params:{auth:{token}}}`
3. 收到 `hello-ok` 确认连接

**理由:** 这是 Gateway 要求的握手流程，token 通过 params.auth.token 传递。

### 3. 重连策略

**决策:** 指数退避重连，最大间隔 30s

**参数:**
- 初始间隔: 800ms
- 倍数: 2x
- 最大间隔: 30s

**理由:** 避免重连风暴，给服务端恢复时间。

### 4. 数据缓存策略

**决策:** 使用 React Context + useReducer，不引入 SWR/React Query

**理由:**
- 项目规模不大，Context 足够
- 减少依赖
- WS 本身提供实时更新，不需要复杂的缓存失效逻辑

### 5. Chat 流式渲染

**决策:** 监听 `chat` event，逐字追加到消息内容

**实现:**
- 发送 `chat.send` 后立即返回 `{runId, status:"started"}`
- 监听 `chat` event 流式推送内容
- 使用 react-markdown 渲染 Markdown
- `chat.abort` 停止当前运行

## Risks / Trade-offs

### Risk 1: WebSocket 连接在服务端不可用
**Mitigation:** 所有 WS 相关代码放在 "use client" 组件中，静态导出时在客户端建立连接。

### Risk 2: 断线期间数据丢失
**Mitigation:** 重连后重新请求关键数据（sessions.list, models.list 等），显示"正在重连"状态。

### Risk 3: Token 泄露
**Mitigation:** Token 通过环境变量或 URL 参数配置，不硬编码。生产环境应使用安全存储。

### Risk 4: 大量事件导致性能问题
**Mitigation:** 使用事件节流，logs.tail 考虑限制显示条数。

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                      Browser                             │
├─────────────────────────────────────────────────────────┤
│  GatewayProvider (React Context)                        │
│  ┌─────────────────────────────────────────────────────┐│
│  │  useGateway()  │  useGatewayData()  │  useGatewayEvent() │
│  └─────────────────────────────────────────────────────┘│
│                         │                                │
│  ┌─────────────────────────────────────────────────────┐│
│  │              GatewayClient (EventEmitter)            ││
│  │  - connect() / disconnect() / reconnect()            ││
│  │  - request<T>(method, params)                        ││
│  │  - on(event, handler)                                ││
│  │  - 自动重连、心跳响应、请求超时                        ││
│  └─────────────────────────────────────────────────────┘│
│                         │                                │
│  ┌─────────────────────────────────────────────────────┐│
│  │                 WebSocket (native)                   ││
│  └─────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────┘
                          │
                          ▼
┌─────────────────────────────────────────────────────────┐
│              OpenClaw Gateway (127.0.0.1:18789)          │
└─────────────────────────────────────────────────────────┘
```

## Migration Plan

1. **Phase 1:** 创建 GatewayClient SDK + GatewayProvider
2. **Phase 2:** 改造 Dashboard、Models、Crons、Skills 页面
3. **Phase 3:** 新增 Chat、Logs、Config 页面
4. **Phase 4:** 更新导航和布局，添加连接状态指示

**Rollback:** 每个 Phase 可独立回滚，保留原有静态数据 fetch 代码作为 fallback。
