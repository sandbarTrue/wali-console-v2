# DEVELOPMENT_PLAN.md — PEVN Agent 军团开发计划

> 更新时间：2026-03-01
> 仓库：wali-console (main 分支)
> 默认编码模型：GPT-5.2（Gemini 部分除外）

---

## 阶段总览

| 阶段 | 名称 | 状态 | 时间 |
|------|------|------|------|
| Phase 1 | PEVN 核心模块 | ✅ 已完成 | 02-28 ~ 03-01 |
| Phase 2 | 验证引擎 | ✅ 已完成 | 03-01 |
| Phase 3 | 多 Agent 协调 | ✅ 已完成 | 03-01 |
| Phase 4 | 上下文保护 + 成本优化 | ✅ 已完成 | 03-01 |

---

## Phase 1: PEVN 核心模块 ✅

**已完成，代码已合并到 main。**

| Step | 模块 | 来源 | 文件 |
|------|------|------|------|
| S2 | Event Bus | A 组 | `server/event-daemon.js` |
| S3 | Plan Manager | A 组 | `src/app/api/plans/` |
| S4 | Context Vault | A 组 | `scripts/vault.sh` |
| S5 | Verify Runner | B 组 | `scripts/verify-runner.sh` |
| S7 | Test Generator | A 组 | `scripts/test-generator.sh` |
| S8 | Policy Gate | - | `scripts/gate.sh` |
| S9 | Agent Status Panel | A 组 | `src/components/AgentStatusPanel.tsx` |
| S10 | Checklist Panel | B 组 | `src/components/ChecklistPanel.tsx` |
| S11 | Verify Dashboard | B 组 | `src/components/VerifyDashboard.tsx` |
| S12 | Install Scripts | B 组 | `scripts/install-*.sh` |
| S14 | Batch Runner | B 组 | `scripts/batch-runner.sh` |

---

## Phase 2: 验证引擎 ✅

**目标**：让 Agent 自己验证代码质量，失败时自动重试（Reflexion 模式）

### S20: Reflexion 循环
- **模型**: GPT-5.2
- **描述**: verify 失败 → 生成反思 → 带反思上下文重新执行 → 再验证
- **文件**: `scripts/reflexion-runner.sh`
- **验收**: 
  - 故意写一个有 bug 的任务
  - 观察 Agent 自动发现问题并修复
  - 最多 3 轮重试

### S21: Agent-as-a-Judge
- **模型**: GPT-5.2
- **描述**: 用 LLM 对代码做多维度评分（正确性、可维护性、安全性）
- **文件**: `scripts/judge.sh`
- **验收**:
  - 对 Phase 1 的代码跑一遍 judge
  - 评分结果写入 `reports/`

### S22: 验证结果可视化
- **模型**: GPT-5.2
- **描述**: 在 Dashboard 展示验证结果（通过率、失败原因、趋势）
- **文件**: `src/components/VerifyTrend.tsx`

### S6: 截图验证（视觉回归）
- **模型**: Gemini-3-Pro ⚡
- **描述**: 对前端页面截图，用视觉模型判断 UI 是否正确
- **文件**: `scripts/screenshot-verify.sh`
- **依赖**: 前端需正常运行在 :3800

---

## Phase 3: 多 Agent 协调 ✅

**目标**：多个 Coco 实例并行开发，互不冲突

### S30: 并行调度器
- **模型**: GPT-5.2
- **描述**: 升级 batch-runner，支持多 Agent 并行（含锁机制）
- **文件**: `scripts/batch-runner.sh`（升级）
- **验收**:
  - 2 个 Agent 同时开发不同模块
  - 文件冲突自动检测和解决

### S31: Agent 通信
- **模型**: GPT-5.2
- **描述**: Agent 间通过 Event Bus 通信（依赖完成通知、冲突报警）
- **文件**: `server/event-daemon.js`（升级）

### S32: 工作区隔离
- **模型**: GPT-5.2
- **描述**: 每个 Agent 用独立 git worktree，合并时自动 resolve
- **文件**: `scripts/workspace-manager.sh`

---

## Phase 4: 上下文保护 + 成本优化 ✅

**目标**：解决 Agent 失忆问题，控制 token 消耗

### S40: 3 层上下文保护
- **模型**: GPT-5.2
- **描述**:
  - L1: Vault 自动 checkpoint（每步完成后）
  - L2: Plan 文件自动恢复（session 启动时读 plan）
  - L3: Event Bus 回放（断点续传）
- **文件**: `scripts/context-guard.sh`

### S41: Token 预算管理
- **模型**: GPT-5.2
- **描述**: 每个任务设 token 预算，超预算自动降级或暂停
- **文件**: `scripts/budget-manager.sh`

### S42: 成本仪表盘
- **模型**: GPT-5.2
- **描述**: 展示每个任务/Agent 的 token 消耗、成本趋势
- **文件**: `src/components/CostDashboard.tsx`

---

## 编码规范

见 [CODING_STANDARDS.md](./CODING_STANDARDS.md)

所有 Coco 任务 Prompt 必须引用编码规范。

## 模型分工

| 模型 | 用途 | 备注 |
|------|------|------|
| **GPT-5.2** | 所有编码任务 | 默认 |
| **Gemini-3-Pro** | 截图验证 (S6) | 视觉任务专用 |

---

## 里程碑

| 日期 | 里程碑 | 状态 |
|------|--------|------|
| 03-01 | Phase 1 完成 + 代码合并 + 编码规范确立 | ✅ |
| 03-01 | Phase 2 完成（Reflexion + Judge + VerifyTrend + Screenshot） | ✅ |
| 03-01 | Phase 3 完成（workspace-manager + file-lock + Agent通信 + 隔离） | ✅ |
| 03-01 | Phase 4 完成（context-guard + budget-manager + CostDashboard） | ✅ |
| 03-01 | 全链路 E2E 验证通过 (15/15) | ✅ |
