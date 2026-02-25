## Why

当前瓦力看板使用静态 JSON 文件作为数据源，无法实时反映系统状态。用户需要实时监控 OpenClaw Gateway 的运行状态、发送聊天指令、查看实时日志等能力。此变更将看板改造为直连 Gateway WebSocket API 的实时控制台。

## What Changes

- **新增** GatewayClient SDK (`src/lib/gateway-client.ts`) — 封装 WebSocket 连接、认证、RPC 调用、事件订阅
- **新增** GatewayProvider React Context (`src/lib/gateway-provider.tsx`) — 提供 hooks: useGateway, useGatewayData, useGatewayEvent
- **改造** Dashboard 首页 — 从 fetch stats.json 改为 WS 实时数据
- **改造** Models 页 — 实时模型列表和用量
- **改造** Crons 页 — 实时 Cron 列表 + 手动触发
- **改造** Skills 页 — 实时 Skills 状态
- **新增** Chat 页 (`src/app/chat/page.tsx`) — 聊天界面，支持流式回复
- **新增** Logs 页 (`src/app/logs/page.tsx`) — 实时日志流
- **新增** Config 页 (`src/app/config/page.tsx`) — 配置查看和编辑
- **改造** 布局和导航 — basePath 改为 `/console`，添加连接状态指示器
- **新增** URL 参数配置 — 支持 `?gatewayUrl=ws://xxx&token=yyy` 指定远程 Gateway

## Capabilities

### New Capabilities

- `gateway-client`: WebSocket 客户端 SDK，处理连接、认证、RPC、事件、重连
- `gateway-provider`: React Context Provider，提供统一的数据访问 hooks
- `chat-interface`: 聊天界面，支持发送消息、流式回复、工具调用卡片、停止按钮
- `logs-viewer`: 实时日志流查看器
- `config-editor`: 配置查看和编辑界面

### Modified Capabilities

- `dashboard`: 从静态数据改为 WS 实时数据源
- `models-page`: 从静态数据改为 WS 实时数据源
- `crons-page`: 从静态数据改为 WS 实时数据源 + 新增手动触发功能
- `skills-page`: 从静态数据改为 WS 实时数据源

## Impact

**新增文件:**
- `src/lib/gateway-client.ts`
- `src/lib/gateway-provider.tsx`
- `src/app/chat/page.tsx`
- `src/app/logs/page.tsx`
- `src/app/config/page.tsx`
- `src/components/ChatPanel.tsx`
- `src/components/ConnectionIndicator.tsx`

**修改文件:**
- `src/app/page.tsx` — Dashboard 数据源改为 WS
- `src/app/models/page.tsx` — 数据源改为 WS
- `src/app/crons/page.tsx` — 数据源改为 WS + 手动触发
- `src/app/skills/page.tsx` — 数据源改为 WS
- `src/app/layout.tsx` — basePath 改为 `/console`，导航更新，添加连接状态
- `next.config.js` — basePath 配置

**依赖:**
- 无新增 npm 依赖（使用原生 WebSocket API）
- react-markdown 已存在或需安装用于 Chat Markdown 渲染

**环境变量:**
- `NEXT_PUBLIC_GATEWAY_URL` — Gateway WebSocket URL
- `NEXT_PUBLIC_GATEWAY_TOKEN` — 认证 token
