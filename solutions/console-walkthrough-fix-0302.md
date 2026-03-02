# 瓦力控制台走查报告 & 修复方案

**Date:** 2026-03-02
**Author:** Kola
**Status:** 待审批

---

## 一、走查结果

### 逐页截图走查（共 13 个页面）

| # | 页面 | 状态 | 问题描述 |
|---|------|------|---------|
| 1 | 总览 `/dash/` | ❌ 不可用 | 永远"加载数据中..."，WebSocket 连不上 Hub |
| 2 | Hub `/dash/hub/` | ❌ 不可用 | "暂无注册实例"，Hub 服务没启动 |
| 3 | 任务看板 `/dash/tasks/` | ❌ 空数据 | 显示"0 个任务"，但 task-queue.json 有 64 个任务 |
| 4 | 验证趋势 `/dash/verify/` | ❌ 空数据 | "未找到验证结果"，0 份验收报告 |
| 5 | 健康检查 `/dash/health/` | ❌ 崩溃 | 页面渲染崩溃，显示原始 HTML/JSON 错误 |
| 6 | 模型监控 `/dash/models/` | ❌ 不可用 | 永远"加载模型数据中..." |
| 7 | 成本 `/dash/cost/` | ⚠️ 错误 | 红色报错 "not valid JSON"，数据全 0 |
| 8 | 聊天 `/dash/chat/` | ❌ 不可用 | "No sessions"，"Connecting..." |
| 9 | Skills `/dash/skills/` | ❌ 空数据 | 全部 0（实际有 40+ skills）|
| 10 | Cron 任务 `/dash/crons/` | ❌ 空数据 | 全部 0（实际有 3 个 cron）|
| 11 | 日志 `/dash/logs/` | ❌ 不可用 | "Disconnected"，"Waiting for logs..." |
| 12 | 配置 `/dash/config/` | ❌ 不可用 | "Loading configuration..." |
| 13 | 订阅服务 `/dash/subscriptions/` | ✅ 正常 | 数据完整显示 |
| 14 | 任务详情 `/dash/tasks/[id]` | ✅ 正常 | 今天新建，数据正确 |

**结论：13 个页面中只有 2 个正常工作（15%），其余 11 个全部异常。**

---

## 二、根因分析

### 核心问题：Hub 服务没有持久化运行

几乎所有页面的数据都依赖 **Hub（端口 3900）** 的 WebSocket 推送。Hub 没有跑，前端就收不到数据。

```
前端页面 ←WebSocket→ Hub (3900) ←WebSocket→ OpenClaw Gateway (18789)
                        ↑
                    这个没在跑！
```

### 问题分层

| 层级 | 问题 | 影响范围 | 根因 |
|------|------|---------|------|
| **L0: Hub 未运行** | Hub 服务 (3900) 不在运行 | 11 个页面 | Hub 不在 process-monitor.sh 里，没有自动重启 |
| **L1: 任务看板空** | task-queue.json 有数据但看板空 | 任务看板 | 任务看板依赖 Hub 推送，不直接读 JSON |
| **L2: 健康检查崩溃** | 页面渲染 HTML 错误 | 健康检查 | API 返回 403（代理问题），前端没有错误处理 |
| **L3: 成本页报错** | "not valid JSON" | 成本 | budgets API 返回 HTML（代理 403），前端 JSON.parse 崩溃 |
| **L4: 验证报告空** | 0 份报告 | 验证趋势 | verify-reports/ 目录为空（从没真正跑过验证） |
| **L5: Skills/Cron/Config 空** | 全部 0 | 3 个页面 | 这些页面依赖 Hub 从 Gateway 同步数据 |

### 一句话总结

**Hub 是所有数据的枢纽，Hub 不跑 = 控制台不能用。** 其次，直接依赖 API 的页面（健康检查、成本）因为 HTTP 代理问题也会崩溃。

---

## 三、修复方案

### P0: 不修就不能用（3 个）

**P0-1: Hub 服务持久化运行**
- 问题：Hub 不在 process-monitor.sh 里，没有自动重启
- 方案：
  1. 把 Hub 加入 `process-monitor.sh` 监控列表
  2. 用 screen session 启动 Hub（`screen -dmS wali-hub node server/hub/index.js`）
  3. 让 process-monitor 检测到 Hub 挂了就自动重启
- 验收：重启机器后 Hub 自动运行，前端总览页显示数据
- 预计耗时：30 分钟

**P0-2: 任务看板改为双数据源**
- 问题：任务看板只依赖 Hub WebSocket 推送，Hub 挂了就空白
- 方案：
  1. 添加 HTTP API fallback：Hub 不可用时，前端直接调 `/api/tasks` 读取 task-queue.json
  2. `/api/tasks` 已存在但返回空数组 → 改为读取 task-queue.json 并返回完整任务列表
  3. 任务看板优先用 WebSocket 数据，WebSocket 断开时 fallback 到 HTTP API
- 验收：Hub 未运行时，任务看板仍然显示 64 个任务
- 预计耗时：1 小时

**P0-3: 健康检查页面修复**
- 问题：/api/health 返回 403（代理），前端渲染崩溃
- 方案：
  1. health API 内部的 curl 已加 NO_PROXY（A5 已修），但前端页面没处理 API 错误
  2. 健康检查页面添加 error boundary + 降级 UI（显示"连接失败"而非崩溃）
- 验收：/dash/health/ 页面不崩溃，正确显示服务状态
- 预计耗时：30 分钟

### P1: 核心体验缺失（3 个）

**P1-1: 成本页面错误处理**
- 问题：budgets API 返回 HTML，JSON.parse 崩溃
- 方案：成本页面添加 try-catch + 错误提示
- 预计耗时：15 分钟

**P1-2: 验证报告集成**
- 问题：verify-reports/ 目录为空
- 方案：
  1. verify-runner.sh 执行后自动把结果写入 verify-reports/ 目录
  2. 验证趋势页面 API 读取 verify-reports/ 目录
- 预计耗时：1 小时

**P1-3: start.sh 启动脚本完善**
- 问题：Hub 不在启动脚本里
- 方案：修改 start.sh，确保启动顺序：event-daemon → Hub → Next.js
- 预计耗时：30 分钟

### P2: 增强（2 个）

**P2-1: 所有页面添加 HTTP API fallback**
- 方案：Skills、Cron、Config、模型监控等页面，都添加 HTTP API fallback
- 预计耗时：2 小时

**P2-2: 前端全局错误处理**
- 方案：添加全局 Error Boundary，任何页面崩溃都显示友好的错误提示而非白屏
- 预计耗时：30 分钟

---

## 四、执行计划

### Phase A: 让控制台能用（P0 全部，预计 2 小时）

| 步骤 | 做什么 | 验收标准 | 预计耗时 |
|------|--------|---------|---------|
| A1 | Hub 持久化 + process-monitor | Hub 自动运行，总览页有数据 | 30 分钟 |
| A2 | 任务看板 HTTP API fallback | Hub 未运行时看板有数据 | 1 小时 |
| A3 | 健康检查 + 成本页面错误处理 | 不崩溃，正确显示 | 30 分钟 |

### Phase B: 补齐功能（P1 + P2，预计 4 小时）

| 步骤 | 做什么 | 预计耗时 |
|------|--------|---------|
| B1 | start.sh 完善 | 30 分钟 |
| B2 | 验证报告集成 | 1 小时 |
| B3 | 所有页面 HTTP API fallback | 2 小时 |
| B4 | 全局 Error Boundary | 30 分钟 |

---

## 五、Checklist（TDD）

```json
{
  "taskId": "console-walkthrough-fix",
  "items": [
    {"id": "C1", "type": "auto", "description": "Hub 服务在运行", "command": "node -e \"const http=require('http');http.get('http://localhost:3900/health',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log('OK'));}).on('error',e=>console.log('FAIL'));\"", "expectedOutput": "OK"},
    {"id": "C2", "type": "auto", "description": "任务 API 返回数据", "command": "node -e \"const http=require('http');http.get('http://localhost:3000/dash/api/tasks/',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>{const j=JSON.parse(d);console.log(j.length>0?'OK':'EMPTY');});}).on('error',e=>console.log('ERR'));\"", "expectedOutput": "OK"},
    {"id": "C3", "type": "screenshot", "description": "总览页显示数据", "url": "http://localhost:3000/dash/"},
    {"id": "C4", "type": "screenshot", "description": "任务看板显示任务", "url": "http://localhost:3000/dash/tasks/"},
    {"id": "C5", "type": "screenshot", "description": "健康检查不崩溃", "url": "http://localhost:3000/dash/health/"},
    {"id": "C6", "type": "screenshot", "description": "成本页不崩溃", "url": "http://localhost:3000/dash/cost/"}
  ]
}
```

---

**文档状态：待审批**
**下一步：等待周军回复"批准"后开始执行 Phase A**
