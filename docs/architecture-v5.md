# wali-console v5 架构设计 — 自适应通信

## 核心理念

一个配置文件，两种通信模式，运行时自动探测：

```
管理端配置了 OpenClaw Gateway 地址
  ↓
  探测 Gateway WS 是否可达
  ↓
  ┌─ 可达 → 双向模式（Direct）
  │    前端 ←→ 管理端后端 ←→ OpenClaw Gateway
  │    管理端主动拉数据 + 实时事件订阅
  │    指令直接下发
  │
  └─ 不可达 → 单向模式（Push）
       OpenClaw Connector ──→ 管理端后端
       OpenClaw 主动推数据 + 接受指令
       管理端存储状态快照，前端从管理端读
```

## 配置文件

```yaml
# wali-console.config.yaml（管理端侧）
server:
  port: 3000
  host: 0.0.0.0

# OpenClaw 实例配置
agents:
  - id: "main"                          # 实例标识
    name: "主力瓦力"                      # 显示名
    gateway:
      url: "ws://10.37.104.227:18789"   # OpenClaw Gateway WS 地址
      token: "your-gateway-token"        # Gateway 认证 token
    connector:
      token: "agent-secret-abc"          # Connector 反向连接用的 token（单向模式）

# 认证
auth:
  console_token: "console-secret-xyz"    # 前端连后端的 token
```

```yaml
# connector.config.yaml（OpenClaw 侧，单向模式时才需要）
hub:
  url: "wss://your-console.com/ws/agent"  # 管理端地址
  token: "agent-secret-abc"                # 跟管理端配的一致
agent_id: "main"
gateway:
  url: "ws://127.0.0.1:18789"             # 本地 Gateway（loopback 肯定通）
  token: "your-gateway-token"
```

## 两种模式的详细对比

### 双向模式（Direct Mode）

```
┌─────────────┐       ┌─────────────────────────────┐
│  前端浏览器  │←─WS──→│  管理端后端 (Hub)             │
│             │       │                             │
│             │       │  ──WS──→ OpenClaw Gateway   │
│             │       │  ←─事件── (sessions, logs..) │
│             │       │  ──RPC──→ (send, config..)  │
│             │       └─────────────────────────────┘
└─────────────┘
```

- **数据获取**: 管理端后端以 operator 身份连 Gateway WS，直接调 RPC
- **实时事件**: 订阅 Gateway 事件流（日志、会话活动等）
- **指令下发**: 前端 → 管理端后端 → Gateway RPC → 生效
- **优点**: 延迟最低、数据最全、不需要额外进程
- **要求**: 管理端能访问 OpenClaw Gateway（同机器/同内网/VPN）

### 单向模式（Push Mode）

```
┌──────────────┐        ┌──────────────────────────────┐
│  OpenClaw    │───WS──→│  管理端后端 (Hub)              │
│  + Connector │        │                              │
│  (内网/NAT)  │←─指令───│  存储状态快照                  │
│              │        │  广播给前端                    │
└──────────────┘        │         ↕                    │
                        │  ┌──────────────┐            │
                        │  │  前端浏览器    │            │
                        │  └──────────────┘            │
                        └──────────────────────────────┘
```

- **数据获取**: Connector 读本地 Gateway API → 推到管理端
- **实时更新**: Connector 定期推增量 + 事件触发即时推
- **指令下发**: 前端 → 管理端 → 通过 Connector WS 连接下发 → Connector 调本地 Gateway
- **优点**: 只需 OpenClaw 出站连通
- **要求**: OpenClaw 机器上跑一个 Connector 进程

## 自适应探测逻辑

```
管理端启动
  │
  ├─ 对每个 agent 配置：
  │    1. 尝试 WS 连接 agent.gateway.url
  │    2. 发送 connect 握手（带 token）
  │    │
  │    ├─ 成功 → 标记为 Direct 模式
  │    │    • 启动 GatewayBridge（代理 RPC + 转发事件）
  │    │    • 后台每 60s 健康检查
  │    │    • 连接断开 → 降级为 Waiting 状态
  │    │
  │    └─ 失败（超时/拒绝/网络不通）→ 标记为 Push 模式
  │         • 等待 Connector 反向连入
  │         • Connector 连入后标记为 Online
  │         • Connector 断开 → 标记为 Offline
  │
  └─ 模式切换是动态的：
       • Direct 连接断了 → 如果有 Connector 在线 → 自动切 Push
       • Connector 断了但 Direct 能通 → 自动切 Direct
       • 都不通 → Offline，前端展示缓存数据
```

## 统一数据层

不管哪种模式，对前端暴露完全一致的 API：

```typescript
// 前端不感知 Direct 还是 Push
interface AgentAPI {
  // 查询
  getSessions(): Promise<SessionInfo[]>;
  getCronJobs(): Promise<CronJob[]>;
  getUsage(): Promise<UsageData>;
  getTasks(): Promise<BusinessTask[]>;
  getSkills(): Promise<SkillInfo[]>;
  getConfig(): Promise<Record<string, unknown>>;
  
  // 操作
  sendMessage(sessionKey: string, message: string): Promise<void>;
  approveTask(taskId: string): Promise<void>;
  rejectTask(taskId: string, reason: string): Promise<void>;
  updateConfig(patch: Record<string, unknown>): Promise<void>;
  
  // 实时
  onUpdate(domain: string, handler: (data: any) => void): () => void;
}
```

### Direct 模式实现

```typescript
class DirectAgentAPI implements AgentAPI {
  private gw: GatewayClient;  // 复用现有的 gateway-client.ts
  
  async getSessions() {
    const res = await this.gw.request('sessions.list', {});
    return res.sessions;
  }
  
  async sendMessage(sessionKey: string, message: string) {
    await this.gw.request('sessions.send', { sessionKey, message });
  }
  
  onUpdate(domain: string, handler) {
    // 直接订阅 Gateway 事件
    return this.gw.on(`${domain}.update`, handler);
  }
}
```

### Push 模式实现

```typescript
class PushAgentAPI implements AgentAPI {
  private store: StateStore;       // 管理端本地存储的快照
  private connectorWs: WebSocket;  // Connector 的连接
  
  async getSessions() {
    // 从本地存储读
    return this.store.get('sessions');
  }
  
  async sendMessage(sessionKey: string, message: string) {
    // 通过 Connector 连接下发
    this.connectorWs.send(JSON.stringify({
      type: 'command',
      method: 'sessions.send',
      params: { sessionKey, message },
    }));
  }
  
  onUpdate(domain: string, handler) {
    // Connector 推送时触发
    return this.store.subscribe(domain, handler);
  }
}
```

## 模块结构

```
wali-console/
├── config/
│   └── wali-console.config.yaml     # 管理端配置
│
├── server/                           # 管理端后端
│   ├── hub.ts                        # WS Hub 主入口
│   ├── agent-manager.ts              # 管理所有 Agent 连接（Direct + Push）
│   ├── direct-bridge.ts              # Direct 模式：代理 Gateway RPC
│   ├── push-receiver.ts              # Push 模式：接收 Connector 推送
│   ├── state-store.ts                # 统一状态存储
│   ├── console-ws.ts                 # 前端 WS 连接处理
│   └── api-routes.ts                 # REST API（给前端用）
│
├── connector/                        # OpenClaw 侧（单向模式时部署）
│   ├── connector.config.yaml         # Connector 配置
│   ├── index.ts                      # 主入口
│   ├── gateway-reader.ts             # 读本地 Gateway 数据
│   ├── hub-pusher.ts                 # 推到管理端
│   └── command-handler.ts            # 接收并执行管理端指令
│
├── src/                              # 前端（保持 Next.js）
│   ├── lib/
│   │   ├── console-client.ts         # 替代 gateway-client.ts + api.ts
│   │   ├── console-provider.tsx      # 替代 gateway-provider.tsx
│   │   └── types.ts                  # 统一类型
│   ├── components/                   # UI 组件（基本不变）
│   └── app/                          # 页面（数据源换成 console-client）
│
└── docs/
    └── architecture-v5.md            # 本文档
```

## 前端连接状态展示

```
┌──────────────────────────────────────┐
│  🤖 主力瓦力                          │
│  状态: 🟢 在线 (Direct 模式)          │
│  Gateway: ws://10.37.104.227:18789   │
│  延迟: 3ms                           │
│  数据: 实时                           │
└──────────────────────────────────────┘

┌──────────────────────────────────────┐
│  🤖 主力瓦力                          │
│  状态: 🟡 在线 (Push 模式)            │
│  Connector: 已连接 (2s ago)          │
│  数据: 准实时 (~30s延迟)              │
└──────────────────────────────────────┘

┌──────────────────────────────────────┐
│  🤖 主力瓦力                          │
│  状态: 🔴 离线                        │
│  最后在线: 5分钟前                     │
│  数据: 缓存 (5分钟前)                 │
└──────────────────────────────────────┘
```

## 数据同步协议（Push 模式）

### Connector → 管理端

```typescript
// 全量同步（连接时 + 每 5 分钟）
{ type: "sync.full", ts: 1708934400000, payload: {
    sessions: [...],
    tasks: [...],
    usage: { today: {...}, week: {...}, month: {...} },
    crons: [...],
    skills: [...],
    config: {...},
    agent_status: { uptime: 86400, version: "1.2.3" }
}}

// 增量同步（有变化时即时推）
{ type: "sync.delta", ts: 1708934430000, payload: {
    changed: ["tasks", "usage"],   // 哪些域变了
    tasks: [...],                   // 只推变化的域
    usage: { today: {...} },
}}

// 事件推送（实时）
{ type: "event", event: "task.completed", payload: {
    taskId: "xxx",
    title: "...",
    duration_ms: 120000,
    cost_usd: 0.15,
}}

// 心跳（每 15s）
{ type: "heartbeat", ts: 1708934445000, agent_status: {
    uptime: 86415,
    memory: { used: 512, total: 8192 },
    active_tasks: 2,
}}
```

### 管理端 → Connector

```typescript
// 指令下发
{ type: "command", id: "cmd-123", method: "sessions.send", params: {
    sessionKey: "main",
    message: "你好"
}}

// 指令响应（Connector 回）
{ type: "command.result", id: "cmd-123", ok: true, payload: {...} }

// 请求全量同步
{ type: "sync.request" }
```

## 实现优先级

### P0：核心通信层（先跑通）
1. `server/hub.ts` — WS Hub 启动
2. `server/agent-manager.ts` — Direct 探测 + 模式切换
3. `server/direct-bridge.ts` — Direct 模式下代理 Gateway RPC
4. `src/lib/console-client.ts` — 前端统一 API
5. 首页跑通（sessions + usage + status）

### P1：Push 模式
6. `connector/index.ts` — Connector 进程
7. `server/push-receiver.ts` — 接收 Push 数据
8. `server/state-store.ts` — 状态存储 + 缓存

### P2：指令通道
9. 双向指令：前端 → Hub → Gateway/Connector → OpenClaw
10. 任务审批、聊天、配置修改

### P3：迁移现有页面
11. 逐页切换数据源（Tasks、Models、Crons、Skills...）
12. 删除旧代码（stats-collector、ws-server、api.ts 的 fetch 逻辑）
