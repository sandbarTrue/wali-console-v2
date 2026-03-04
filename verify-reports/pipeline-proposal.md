# 修复任务看板数据管道 — 列表页数据缺失+详情页数据断层

**Date:** 2026-03-04
**Task ID:** task-data-pipeline-fix-0304
**Type:** bugfix
**Priority:** P90

## 问题描述

任务看板存在两个数据管道问题：
1. **列表页数据全为零**：列表页通过 Hub WebSocket 获取数据，`event-daemon.js` 的 `convertTaskFormat()` 没有传递 `workflow_phase`、`feishuUrls`、`verify_reports` 等字段
2. **右侧面板工作流条是旧的3步**：`WorkflowProgressBar` 组件仍使用 `提案→执行→验收` 三步，需升级为6步 PEVN 流程
3. **新注册任务缺少 workflow_phase**：`add-task.sh` 没有默认设置 `workflow_phase: created`

## 解决方案

### 1. event-daemon.js 增强
- 新增 `inferWorkflowPhase(task)` — 根据任务状态和已有数据推断 workflow phase
- 新增 `scanVerifyReports(taskId)` — 扫描 verify-reports/ 目录匹配验收报告
- 新增 `readFileContent(filePath)` — 读取 solution/testcase markdown 内容
- `convertTaskFormat()` 增加透传：workflow_phase, feishuUrls, solutionContent, testcaseContent, verify_reports

### 2. tasks/page.tsx 前端升级
- WorkflowProgressBar 从3步改为6步：提案→方案→测试→执行→验收→通知
- 新增飞书文档链接区域（Proposal/Solution/TestCase/Verify）
- Phase tag 在任务卡片上显示

### 3. add-task.sh 默认值
- 新注册任务默认 workflow_phase: "created" + title 字段

## 影响范围
- server/event-daemon.js — 数据转换层
- src/app/tasks/page.tsx — 前端列表页
- skills/task-manager/scripts/add-task.sh — 任务注册脚本
