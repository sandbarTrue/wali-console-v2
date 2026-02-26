# wali-console 通信协议 v1

## 总览

```
                    ┌─────────────────────────────────┐
                    │         管理端 (Hub)              │
                    │         wss://公网:443            │
                    │                                 │
                    │  ┌─────────┐    ┌────────────┐  │
  OpenClaw ────WS───│→ │ AgentWS │    │ ConsoleWS  │←─│── 前端浏览器
  Connector         │  │ Handler │    │ Handler    │  │
                    │  └────┬────┘    └─────┬──────┘  │
                    │       │               │         │
                    │       ▼               ▼         │
                    │  ┌──────────────────────────┐   │
                    │  │      StateStore          │   │
                    │  │  (内存 + 持久化缓存)      │   │
                    │  └──────────────────────────┘   │
                    └─────────────────────────────────┘
```

两条 WS 连接：
- **Agent WS** (`/ws/agent`): OpenClaw Connector 连入，推数据 + 收指令
- **Console WS** (`/ws/console`): 前端浏览器连入，读数据 + 发指令

Direct 模式下，Hub 内部自己作为 Connector 角色连本地/内网 Gateway。

## 配置文件

### 管理端 `console.yaml`

```yaml
server:
  port: 3000
  # TLS 由 nginx/caddy 反代处理，Hub 自身跑 HTTP

agents:
  - id: "main"
    name: "主力瓦力"
    # Direct 模式：Hub 主动连 OpenClaw Gateway
    gateway:
      url: "ws://10.37.104.227:18789"
      token: "gw-token-xxx"
    # Push 模式：Connector 反向连入时的验证
    connector:
      token: "agent-token-abc"

auth:
  # 前端连 Hub 的 token
  console_token: "console-token-xyz"
```

### OpenClaw 侧 `connector.yaml`

```yaml
agent:
  id: "main"
  name: "主力瓦力"

hub:
  url: "wss://console.example.com/ws/agent"
  token: "agent-token-abc"

gateway:
  url: "ws://127.0.0.1:18789"
  token: "gw-token-xxx"

sync:
  full_interval: 300        # 全量同步间隔（秒），默认 5 分钟
  delta_interval: 10        # 增量同步间隔（秒），默认 10 秒
  heartbeat_interval: 15    # 心跳间隔（秒）
```

## WS 协议

### 1. 握手

Agent 连入后第一条消息必须是 `auth`：

```
→ Agent 发送:
{
  "type": "auth",
  "agent_id": "main",
  "token": "agent-token-abc",
  "version": "1.0.0",
  "capabilities": ["sync", "command", "event"]
}

← Hub 回复:
{
  "type": "auth.ok",
  "mode": "push",
  "server_time": 1708934400000
}

或拒绝:
{
  "type": "auth.fail",
  "reason": "invalid token"
}
```

前端连入同理：

```
→ Console 发送:
{
  "type": "auth",
  "token": "console-token-xyz"
}

← Hub 回复:
{
  "type": "auth.ok",
  "agents": [
    { "id": "main", "name": "主力瓦力", "mode": "push", "online": true }
  ]
}
```

### 2. 消息类型总表

#### Agent → Hub

| type | 说明 | 触发时机 |
|------|------|---------|
| `auth` | 握手认证 | 连接时 |
| `sync.full` | 全量状态快照 | 连接后首次 + 每 5 分钟 |
| `sync.delta` | 增量更新 | 每 10 秒（有变化时） |
| `event` | 实时事件 | 任务完成/失败/进度等 |
| `heartbeat` | 心跳 | 每 15 秒 |
| `command.result` | 指令执行结果 | 收到指令并执行后 |

#### Hub → Agent

| type | 说明 |
|------|------|
| `auth.ok` / `auth.fail` | 认证结果 |
| `command` | 下发指令（调 Gateway RPC） |
| `sync.request` | 要求立即全量同步 |
| `ping` | 保活探测 |

#### Hub → Console（前端）

| type | 说明 |
|------|------|
| `auth.ok` | 认证成功 + agent 列表 |
| `state.full` | 某 agent 的全量状态（前端首次加载） |
| `state.delta` | 增量更新（透传 agent 推来的变化） |
| `event` | 实时事件（透传） |
| `agent.status` | agent 上下线通知 |
| `command.result` | 指令执行结果回传 |

#### Console → Hub

| type | 说明 |
|------|------|
| `auth` | 握手认证 |
| `subscribe` | 订阅某 agent 的数据 |
| `command` | 发指令给某 agent |
| `query` | 查询历史数据 |

### 3. 数据结构

#### sync.full — 全量快照

```json
{
  "type": "sync.full",
  "ts": 1708934400000,
  "payload": {
    "agent_status": {
      "uptime": 86400,
      "version": "1.2.3",
      "memory_mb": 512,
      "gateway_connected": true
    },
    "sessions": [
      {
        "key": "main",
        "kind": "main",
        "model": "claude-opus-4-6",
        "last_active": "2024-02-26T10:00:00Z",
        "message_count": 150
      }
    ],
    "tasks": [
      {
        "id": "task-001",
        "title": "重构通信层",
        "status": "active",
        "executions": [...]
      }
    ],
    "usage": {
      "today": { "calls": 120, "cost": 3.50, "tokens": { "input": 500000, "output": 200000 } },
      "week":  { "calls": 800, "cost": 25.00, "tokens": { "input": 3000000, "output": 1200000 } },
      "month": { "calls": 3200, "cost": 95.00, "tokens": { "input": 12000000, "output": 5000000 } },
      "models": {
        "anthropic/claude-opus-4-6": {
          "calls": 100, "cost": 3.20,
          "today": { "calls": 10, "cost": 0.50 },
          "week": { "calls": 70, "cost": 2.80 },
          "month": { "calls": 100, "cost": 3.20 }
        }
      }
    },
    "crons": [
      { "id": "cron-1", "name": "heartbeat", "schedule": "*/30 * * * *", "enabled": true, "last_run": "...", "last_status": "success" }
    ],
    "skills": [
      { "name": "stock-analysis", "type": "custom", "status": "active", "description": "..." }
    ]
  }
}
```

#### sync.delta — 增量更新

```json
{
  "type": "sync.delta",
  "ts": 1708934410000,
  "payload": {
    "changed": ["tasks", "usage"],
    "tasks": [
      { "id": "task-001", "status": "done", "finished_at": "2024-02-26T10:05:00Z" }
    ],
    "usage": {
      "today": { "calls": 121, "cost": 3.55 }
    }
  }
}
```

#### event — 实时事件

```json
{
  "type": "event",
  "event": "task.completed",
  "ts": 1708934420000,
  "payload": {
    "task_id": "task-001",
    "title": "重构通信层",
    "duration_ms": 120000,
    "cost_usd": 0.15,
    "executor": "claude-code"
  }
}
```

#### command — 指令下发

```json
// Console → Hub → Agent
{
  "type": "command",
  "id": "cmd-uuid-123",
  "agent_id": "main",
  "method": "sessions.send",
  "params": {
    "sessionKey": "main",
    "message": "你好"
  }
}

// Agent → Hub → Console (结果)
{
  "type": "command.result",
  "id": "cmd-uuid-123",
  "ok": true,
  "payload": { "delivered": true }
}
```

### 4. 心跳与断线

```
Agent:
  每 15 秒发 heartbeat
  Hub 45 秒没收到 → 标记 Agent 离线

Hub:
  每 30 秒对 Agent 发 ping (WS ping frame)
  Agent 回 pong → 连接正常
  无 pong → 关闭连接

Agent 断线重连:
  立即重试 → 5s → 10s → 30s → 60s（指数退避，上限 60s）
  重连成功后发 sync.full
```

### 5. Direct 模式内部实现

当 Hub 发现能直连 Gateway 时，不等 Connector，自己内部跑一个"虚拟 Connector"：

```
Hub 内部:
  ┌──────────────────────────┐
  │  DirectBridge            │
  │                          │
  │  GatewayClient ──WS──→ OpenClaw Gateway
  │       │                  │
  │       ├─ RPC 调用        │
  │       ├─ 事件订阅        │
  │       └─ 转换为标准格式   │──→ StateStore（同一个）
  │                          │
  └──────────────────────────┘
```

对 StateStore 和前端来说，数据格式完全一样，不管数据来自 Connector 还是 DirectBridge。

### 6. 模式探测与切换

```
Hub 启动
  │
  ├─ 对每个 agent：
  │    tryDirect(gateway.url, gateway.token)
  │      ├─ 成功 → mode = "direct"
  │      │    启动 DirectBridge
  │      │    每 60s 健康检查
  │      │
  │      └─ 失败 → mode = "waiting"
  │           等待 Connector 连入
  │           Connector 连入 → mode = "push"
  │
  │  运行时切换：
  │    Direct 断了：
  │      有 Connector → 切 push
  │      无 Connector → 切 offline
  │    Connector 断了：
  │      tryDirect → 成功 → 切 direct
  │      tryDirect → 失败 → 切 offline
  │    都在线：优先 direct（延迟更低）
  │
  └─ 状态变更时广播给所有 Console:
       { type: "agent.status", agent_id: "main", mode: "direct", online: true }
```

## 可支持的 Command 列表

| method | 说明 | 参数 |
|--------|------|------|
| `sessions.list` | 获取会话列表 | `{}` |
| `sessions.send` | 发消息到会话 | `{ sessionKey, message }` |
| `sessions.history` | 获取会话历史 | `{ sessionKey, limit }` |
| `cron.list` | 获取 cron 列表 | `{}` |
| `cron.run` | 手动触发 cron | `{ jobId }` |
| `config.get` | 获取配置 | `{}` |
| `config.patch` | 修改配置 | `{ patch }` |
| `task.approve` | 审批任务 | `{ taskId }` |
| `task.reject` | 拒绝任务 | `{ taskId, reason }` |
| `skills.list` | 获取技能列表 | `{}` |

Direct 模式：Hub 直接转发为 Gateway RPC 调用。
Push 模式：Hub 通过 WS 发给 Connector，Connector 在本地调 Gateway 后回结果。

## 安全

- Agent WS 和 Console WS 分离端点，不同 token
- 所有 WS 走 wss://（TLS），由 nginx/caddy 反代终结
- Token 在 auth 消息里传，不放 URL 参数
- Hub 验证 agent_id + token 匹配
- Command 执行有 method 白名单，不允许任意 RPC

## 实现计划

### P0: 核心骨架 — 先跑通
1. `server/hub.ts` — WS 服务端，处理 Agent + Console 连接
2. `server/state-store.ts` — 内存状态存储
3. `server/direct-bridge.ts` — Direct 模式桥接 Gateway
4. `connector/index.ts` — Connector 主进程
5. `connector/gateway-reader.ts` — 读本地 Gateway 数据
6. `src/lib/console-client.ts` — 前端 WS 客户端
7. `src/lib/console-provider.tsx` — React Context Provider

### P1: 首页跑通
8. 首页接入 console-client，展示 agent 状态 + usage
9. 连接状态指示器改为显示 Direct/Push/Offline

### P2: 全部页面迁移
10. Tasks / Models / Crons / Skills / Logs / Config / Chat
11. 删除旧代码（stats-collector / ws-server / api.ts fetch 逻辑）

### P3: 指令通道
12. Chat 页面通过 command 发消息
13. 任务审批/拒绝
14. 配置修改
