# PEVN v3.0 设计 vs 现有实现 — Gap Analysis

**Date:** 2026-03-01
**Author:** Kola
**方法:** 逐章对照设计文档，标记每个功能点的实现状态

---

## 一、目标（5 个量化指标）

| 维度 | 目标 | 量化指标 | 现状 | Gap |
|------|------|---------|------|-----|
| 可靠性 | 消除偷懒不验证 | 验证覆盖率 100% | verify-runner.sh 存在但未强制集成到流程 | 🔴 |
| 完整性 | 消除跳步骤 | 步骤遗漏率 < 5% | context-guard 有 step tracking，但无强制门禁 | 🟡 |
| 记忆力 | 消除关键信息丢失 | Context 保持率 > 95% | vault + context-guard 有 3 层保护 | 🟡 |
| 沟通力 | 验证完主动通知 | 通知及时率 100% | event-daemon 通知修复了，但卡片内容空 | 🔴 |
| 效率 | 多 Agent 并行协作 | 任务完成速度 3x | batch-runner + workspace-manager 有，但未实战验证 | 🟡 |

---

## 二、三端协同

| 载体 | 设计 | 现状 | Gap |
|------|------|------|-----|
| 前端页面 (wali-console) | 实时管理中心：任务进度、Agent 状态、Checklist 审核、截图预览 | Next.js 用了 `output: 'export'`，API routes 不生效 | 🔴 前端只是静态页面，无 API 功能 |
| 飞书文档 | Solution/Plan/Report 沉淀 | 没有自动创建飞书文档，所有 proposal 是本地 .md 文件 | 🔴 未集成飞书文档 |
| 飞书群 | 审核卡片、告警、完成通知 | event-daemon 能发卡片，但内容空（只有标题） | 🟡 |

---

## 三、PEVN 循环（核心流程）

### 3.1 按复杂度选流程

| 设计 | 现状 | Gap |
|------|------|-----|
| 高复杂度: Solution → Plan → Execute → Verify → Notify | 没有 Solution 阶段 | 🔴 缺 Solution |
| 中复杂度: Plan → Execute → Verify → Notify | 基本有（plan + coco + verify-runner + event-daemon）| 🟡 未端到端串联 |
| 低复杂度: Plan(极简) → Execute → Verify → Notify | 同上 | 🟡 |

### 3.2 完整流程各环节

| 环节 | 设计要求 | 现有实现 | Gap |
|------|---------|---------|-----|
| SOLUTION | 调研 + 方案设计，输出到 solutions/ | ❌ 没有 solutions/ 目录，没有 solution 流程 | 🔴 |
| 🔒 Solution Review | 人类审核方案 | ❌ 没有审核门禁 | 🔴 |
| PLAN | 步骤分解 + Checklist | ✅ plans/ + proposals/ 存在 | 🟡 Checklist 不规范 |
| 🔒 Plan Review | 人类审核 | ❌ 跳过了，直接执行 | 🔴 |
| AGENT SELECT | 读 agent-priority.json | ❌ 硬编码 gpt-5.2 | 🔴 |
| EXECUTE | Checklist 驱动，TDD | ✅ coco-wrapper + Coco 执行 | 🟡 没传 Checklist |
| VERIFY L1 | lint/test/build | ✅ verify-runner --dry-run 能跑 | 🟡 未实际跑 |
| VERIFY L2 | ConVerTest 测试 | ❌ 完全没实现 | 🔴 |
| VERIFY L3 | 截图验证 | 🟡 screenshot-verify.sh 存在，未实际跑 | 🟡 |
| VERIFY L4 | Agent-as-a-Judge | 🟡 judge.sh 存在，dry-run 能跑，未实际跑 | 🟡 |
| VERIFY L5 | Policy Gate | ✅ gate.sh 存在 | ✅ |
| VERIFY L6 | 人类审核 | ❌ 完全没有 | 🔴 |
| REPORT | 生成验证报告到飞书文档 | ❌ 没有自动生成 report 到飞书 | 🔴 |
| NOTIFY | 飞书群卡片 + 链接 | 🟡 卡片能发但内容空，无链接 | 🟡 |
| REFLECT | 失败反思 + 重试 | 🟡 reflexion-runner.sh 存在，未实际跑 | 🟡 |

### 3.3 Checklist 系统

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| auto/screenshot/review 三种类型 | ❌ Checklist 没有类型区分 | 🔴 |
| 在 Execute 之前生成并审核 | ❌ 没有 Checklist 审核环节 | 🔴 |
| TDD 思路：Agent 带着验收标准去编码 | ❌ Coco prompt 没包含验收标准 | 🔴 |

---

## 四、验证引擎 v2.0（6 层）

| Layer | 设计 | 现状 | Gap |
|-------|------|------|-----|
| L1: 自动化验证 | lint/test/build/health-check | verify-runner.sh 有框架 | 🟡 |
| L2: ConVerTest 测试 | 3 Agent 生成测试 + 多数投票 + 交叉运行 | ❌ 完全没有 | 🔴 |
| L3: 截图验证 | browser.screenshot + VLM | screenshot-verify.sh 存在 | 🟡 |
| L4: Agent-as-a-Judge | 2+ Agent 独立评审 | judge.sh 只有单 Agent | 🟡 |
| L5: Policy Gate | 安全策略门禁 | gate.sh 有基础版本 | 🟡 |
| L6: 人类审核 | 高风险任务需人类确认 | ❌ 完全没有 | 🔴 |

---

## 五、Agent 军团

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| agent-priority.json 配置 | ❌ 没有此文件，硬编码 gpt-5.2 | 🔴 |
| 多模型路由 (tier1/2/3/4) | ❌ 没有路由逻辑 | 🔴 |
| SubAgent 集成 (checklist-verifier, test-generator, code-reviewer) | ❌ .coco/agents/ 没有配置 | 🔴 |
| 引擎降级 (Coco → Claude Code → Opus) | ❌ 没有降级逻辑 | 🔴 |

---

## 六、Context Rot 防护

| 层级 | 设计 | 现状 | Gap |
|------|------|------|-----|
| 第一层: 实时防护 | Context Vault 实时写入 | ✅ vault.sh 能工作 | ✅ |
| 第二层: 周期防护 | 每 3 步健康度检查 + 记忆压缩 | ❌ 没有自动周期检查 | 🔴 |
| 第三层: 恢复防护 | 新 session 自动恢复 | 🟡 context-guard restore 能工作 | 🟡 |

---

## 七、文档体系

| 层级 | 设计 | 现状 | Gap |
|------|------|------|-----|
| Solution (方案设计) | solutions/ 目录 | ❌ 目录不存在 | 🔴 |
| Plan (执行计划) | plans/ 目录 | ✅ 存在 | ✅ |
| Report (验证报告) | reports/ 目录 + 飞书文档 | 🟡 reports/ 存在但不自动生成飞书文档 | 🟡 |

---

## 八、数据通信

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| Event Daemon 消息总线 | ✅ event-daemon.js 在跑 | ✅ |
| WebSocket 广播 | ✅ 有 | ✅ |
| 飞书 IM 通知 | ✅ 改用 IM API 直发 | ✅ |
| 核心事件列表 (task.created, solution.ready, plan.generated, ...) | 🟡 部分事件有 | 🟡 |

---

## 九、人类审核门禁

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| 按风险等级触发审核 | ❌ 没有风险等级判断 | 🔴 |
| 飞书群审核卡片 | ❌ 没有审核卡片（只有通知卡片）| 🔴 |
| 超时 4h 自动提醒 | ❌ 没有 | 🔴 |

---

## 十、错误恢复与回滚

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| Reflexion 分析 + 重试 ≤3 | 🟡 reflexion-runner.sh 有框架 | 🟡 |
| 3 次仍失败 → 升级人类 | ❌ 没有升级逻辑 | 🔴 |
| Agent 崩溃恢复 | 🟡 screen-monitor 检测，但误判严重 | 🟡 |

---

## 十一、成本监控

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| 每次调用记录 token | 🟡 budget-manager.sh 能记录 | 🟡 手动调用 |
| 每日预算上限 + 告警 | ❌ 没有每日上限 | 🔴 |
| 自动降级 (Opus → Sonnet → Coco) | ❌ 没有降级逻辑 | 🔴 |

---

## 十二、安全边界

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| 白名单/红线定义 | gate.sh 有基础 | 🟡 |
| Policy Gate 阻断 | gate.sh 能拦截无 proposal | 🟡 |
| 🔴 Coco 执行了 git init | 没有防护 | 🔴 实战验证发现 |

---

## 十三、批量编排器

| 设计要求 | 现状 | Gap |
|---------|------|-----|
| 零 LLM 成本的批量编排 | ✅ batch-runner.sh | ✅ |
| 并行调度 (无依赖任务并行) | 🟡 batch-runner 有框架 | 🟡 |
| 多引擎支持 (--engine coco/claude-code/auto) | ❌ 硬编码 Coco | 🔴 |
| TODO 间依赖图 + 并行启动 | 🟡 有 dependsOn 字段 | 🟡 |
| workspace 隔离 (--isolation) | ✅ workspace-manager + file-lock | ✅ |

---

## 汇总

| 状态 | 数量 | 占比 |
|------|------|------|
| 🔴 缺失/严重不足 | 24 | 48% |
| 🟡 有框架但不完整 | 20 | 40% |
| ✅ 基本符合 | 6 | 12% |

**结论：现有实现只覆盖了设计方案的约 12% 可用，40% 有骨架但没肉，48% 完全缺失。**

---

## 优先修复（按影响排序）

### P0 — 不修就不能用
1. **前端 API 不工作** — `output: 'export'` 导致 API routes 无效
2. **没有人类审核环节** — 直接跳到执行，违反核心设计
3. **通知内容空** — 卡片没有产出摘要
4. **Coco 安全围栏缺失** — 可以 git init 毁掉仓库

### P1 — 核心流程缺失
5. **Solution 阶段** — 没有方案设计环节
6. **agent-priority.json** — 没有多模型路由
7. **Checklist 系统** — 没有 auto/screenshot/review 类型
8. **ConVerTest 测试生成** — L2 验证完全没有
9. **飞书文档集成** — 没有自动创建 Solution/Plan/Report 文档

### P2 — 增强
10. Context 周期防护（每 3 步健康度检查）
11. 多引擎支持
12. 自动降级策略
13. Screen-monitor 误判修复
