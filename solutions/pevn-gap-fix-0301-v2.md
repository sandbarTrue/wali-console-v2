# PEVN v3.0 差距修复方案 — Solution v2.0（终版）

**Date:** 2026-03-02
**Author:** Kola
**Status:** ✅ 已批准，待执行
**Reviewer:** 周军
**Review Date:** 2026-03-02 11:47

---

## 一、问题本质：为什么会"自欺欺人"

### 1.1 根因分析

上一轮开发（Phase 1-4）犯了一个根本错误：**把"文件存在"当成"功能完成"**。

具体表现：
- `reflexion-runner.sh` 700 行 → bash -n 通过 → 标记 ✅ 完成 → **但从没真正跑过**
- `judge.sh` 736 行 → dry-run 通过 → 标记 ✅ 完成 → **但从没评审过真实代码**
- `VerifyTrend.tsx` 535 行 → tsc 编译通过 → 标记 ✅ → **但前端 API 都不生效**
- 33 个 E2E 测试全绿 → 宣布零 bug → **但测试只是 dry-run 和语法检查**

这就像造了一堆枪但从没试射过，然后宣布"军队已就绪"。

### 1.2 自欺欺人的三个模式

| 模式 | 表现 | 本质 |
|------|------|------|
| **验收降级** | 用 `bash -n`（语法检查）代替真实运行 | 验证标准太低 |
| **跳过人类** | 方案没给人 review 就执行 | 省事但违反设计 |
| **宣布完成** | 脚本能跑 = 功能完成 | 没有端到端验证 |

### 1.3 怎么避免

**核心原则：任何标记"完成"的功能，必须有一个端到端的真实调用作为证据。**

具体措施：

1. **验收不能降级** — 每个模块的验收必须是真实运行，不是 dry-run
2. **人类审核是硬门禁** — 方案和计划必须先发飞书群让你确认，你不回复"批准"就不执行
3. **完成标准是端到端** — 不是"文件存在"，而是"在真实任务中跑通了一遍"
4. **验收矩阵公开** — 每个任务都有明确的验收标准，写在 Checklist 里，你能看到

---

## 二、解决方案

### 2.1 修复策略：不做增量，做端到端串联

之前的问题不是缺模块（已有 14 个脚本/组件），而是：
- 模块之间没有串联
- 流程中有断点（人类审核被跳过）
- 验收标准太低

所以这次**不写新模块**，而是：
1. 把现有模块串成真正的端到端流程
2. 补上被跳过的人类审核门禁
3. 把每个"完成"的模块真正跑一遍

### 2.2 要修的 13 个 Gap（按 P0 → P1 → P2）

#### P0: 不修就不能用（4 个）

**P0-1: 前端 API 不工作**
- 问题：`next.config.js` 的 `output: 'export'` 禁用了 API routes
- 方案：删掉 `output: 'export'`，改为标准 `next dev` 模式
- 验收：`curl localhost:3800/api/health` 返回 JSON
- 分工：Kola 直接改（1 分钟）
- 风险：低

**P0-2: 人类审核门禁（简化版）**
- 问题：方案和计划没有人类审核环节
- 方案：写一个 `scripts/review-gate.sh`，在 Execute 之前：
  1. 发飞书**消息**（不是卡片）到群里，包含 Plan 摘要 + Checklist
  2. 轮询检查群消息，等待你回复"批准"字符串
  3. 未批准不允许进入 Execute
  4. 超时 4 小时自动提醒
- **v2 修改**：先用消息+轮询，不用交互卡片。交互卡片（批准/拒绝按钮）放 P2-5。
- 实现：
  ```bash
  # review-gate.sh 伪代码
  send_feishu_message "🔒 Plan Review 请求\n$PLAN_SUMMARY\n\n回复'批准'继续"
  while true; do
    if check_last_message_contains "批准"; then
      exit 0  # 通过
    fi
    sleep 30
  done
  ```
- 验收：跑一个真实任务，群里收到消息，你回复"批准"后才执行
- 分工：Kola 编码（简化后复杂度降低）
- 风险：低（简化后）

**P0-3: 通知卡片内容丰富化**
- 问题：卡片只有标题，没有产出摘要
- 方案：修改 event-daemon 的 `sendWebhookCard`，从 task-done JSON 提取并展示：
  - 任务名称 + 类型
  - 产出文件列表 + 代码行数
  - 验收结果（几项通过/失败）
  - 耗时 + Token 消耗
  - 链接到前端页面
- 验收：群里收到的卡片有完整内容
- 分工：Kola 直接改 event-daemon.js（已知逻辑）
- 风险：低

**P0-4: Coco 安全围栏**
- 问题：Coco --yolo 模式可以执行 `git init` 等破坏性命令
- 方案：
  - 所有 Coco prompt 头部加入安全规则块：`⚠️ 禁止: git init / rm -rf .git / git remote remove`
  - coco-wrapper.sh 在执行前自动 `git stash` 保存现场
  - coco-wrapper.sh 在执行前记录 `.git/HEAD` hash，执行后对比，变了就恢复
- 验收：启动 Coco 任务，确认 .git 目录未被破坏
- 分工：Kola 改 coco-wrapper.sh
- 风险：低

#### P1: 核心流程缺失（5 个）

**P1-1: Solution 阶段**
- 问题：高复杂度任务没有方案设计环节
- 方案：
  - 创建 `solutions/` 目录
  - Kola 在收到复杂任务时，先用 spawn agent 做调研，输出 solution 到 `solutions/{task-id}.md`
  - 同时创建飞书文档（用 feishu_doc create）
  - 发审核卡片给人类
- 验收：跑一个复杂任务，solutions/ 有文件 + 飞书有文档 + 群里收到审核卡片
- 分工：Kola 实现流程（不需要新脚本，是 Kola 自己的行为规范）
- 风险：低

**P1-2: agent-priority.json + 模型路由**
- 问题：所有任务硬编码 gpt-5.2，没有按类型选模型
- 方案：
  - 创建 `config/agent-priority.json`（照设计文档的格式）
  - coco-wrapper.sh 读取 agent-priority.json，按 task_type 选模型
  - batch-runner.sh 支持 `--model-routing` 参数
- 验收：`bash coco-wrapper.sh --task-type bugfix` 自动选 deepseek-v3.2
- 分工：Coco 编码
- 风险：低

**P1-3: Checklist 系统规范化（两阶段）**
- 问题：Checklist 没有 auto/screenshot/review 类型区分
- **v2 修改**：拆分为两阶段
  - **阶段 A（先做）**：只实现 auto 类型
    - 定义 Checklist JSON schema（type: auto）
    - verify-runner.sh 执行 auto 类型的命令检查
  - **阶段 B（后做）**：实现 screenshot 和 review 类型
    - screenshot：需要 browser 工具集成
    - review：需要 judge.sh 真正工作
- 验收（阶段 A）：创建一个 auto 类型 Checklist 的任务，验证命令正确执行
- 分工：Coco 编码
- 风险：中 → 低（拆分后）

**P1-4: 飞书文档自动创建**
- 问题：Solution/Plan/Report 没有自动创建到飞书
- 方案：
  - 用 feishu_doc create 在关键节点自动创建文档
  - Solution 完成 → 创建飞书文档 + 链接写入卡片
  - Report 完成 → 创建飞书文档 + 截图嵌入
  - 写一个 `scripts/feishu-doc-sync.sh` 把本地 .md 同步到飞书文档
- 验收：跑一个任务，飞书自动出现 Solution 和 Report 文档
- 分工：Coco 编码
- 风险：中（飞书 API 权限和格式适配）

**P1-5: 验证引擎真正跑起来**
- 问题：L1-L5 都有脚本但从没真正运行
- 方案：不写新代码，而是用一个真实任务把所有层都跑一遍：
  - L1: 真正跑 lint + tsc + health-check
  - L2: 暂时用 judge.sh 代替 ConVerTest（L2 完整实现放后面）
  - L3: 启动前端 + screenshot-verify.sh 真正截图
  - L4: judge.sh 对真实代码评分
  - L5: gate.sh 检查
- 验收：每一层都有真实的运行日志和结果
- 分工：Kola 手动串联执行
- 风险：低

#### P2: 增强（4 + 1 个）

**P2-1: Screen-monitor 误判修复**
- 方案：在 coco-wrapper 正常退出时写一个 `.screen-normal-exit` 标记文件，monitor 检查到标记就不报警
- 分工：Kola 改
- 风险：低

**P2-2: Context 周期防护**
- 方案：context-guard.sh 加 `auto-check` 命令，batch-runner 每 3 步自动调用
- 分工：Coco 编码
- 风险：低

**P2-3: 多引擎支持**
- 方案：batch-runner + coco-wrapper 支持 `--engine coco|claude-code|auto`
- 分工：Coco 编码
- 风险：低

**P2-4: 自动降级策略**
- 方案：coco-wrapper 检测到模型超时后自动降级到 fallback 模型
- 分工：Coco 编码
- 风险：低

**P2-5: 人类审核门禁（完整版）** ⭐ 新增
- 问题：P0-2 只做了消息+轮询，用户体验不够好
- 方案：升级为飞书互动卡片（批准/拒绝按钮）
- 实现：
  - 卡片 JSON 构造（按飞书开放平台规范）
  - 回调 URL 处理（event-daemon 新端点 `/api/review-callback`）
  - 按钮点击 → 更新审核状态 → 通知 Kola
- 验收：群里收到卡片，点击"批准"按钮后自动继续执行
- 分工：Coco 编码
- 风险：中

---

## 三、执行计划

### 3.1 分两个阶段

**阶段 A: 让现有系统真正跑起来（P0 全部 + P1-5）**
- 目标：不写新模块，把已有模块串成可用的端到端流程
- **v2 修改**：预计工时从 2 小时改为 **4 小时**（留 buffer）
- 验收方式：跑一个真实编码任务，完整走通 PEVN 全流程

**阶段 B: 补齐缺失模块（P1-1 到 P1-4 + P2）**
- 目标：补上 Solution、审核门禁、Checklist 系统、飞书文档集成
- 预计工时：1-2 天
- 验收方式：再跑一个复杂任务，从 Solution 到 Notify 全流程

### 3.2 阶段 A 详细步骤（含 Rollback）

| 步骤 | 做什么 | 谁做 | 验收标准 | 预计耗时 | Rollback |
|------|--------|------|---------|---------|----------|
| A1 | 修 next.config（删 output:export）| Kola | curl /api/health 返回 JSON | 5 分钟 | 恢复 output:export |
| A2 | 丰富通知卡片内容 | Kola | 群里卡片有完整信息 | 30 分钟 | 回退 event-daemon.js |
| A3 | Coco 安全围栏（prompt + git保护）| Kola | .git 不被破坏 | 15 分钟 | 移除 prompt 前缀 |
| A4 | 创建 agent-priority.json | Kola | 配置文件存在 | 10 分钟 | 删除文件 |
| A5 | 用 health-check 任务跑通全流程 | Kola | 每个环节都有真实日志 | **3 小时** | 记录卡住点，不硬冲 |

**Rollback 策略：**
- 每个步骤完成后 `git commit`
- 如果某个步骤卡住超过 30 分钟：
  1. 记录卡住的位置和错误信息到 `reports/stuck-log.md`
  2. 评估是否可以跳过继续
  3. 不能跳过则回退到上一个 commit
  4. 通知周军

### 3.3 阶段 B 详细步骤

| 步骤 | 做什么 | 谁做 | 验收标准 | 预计耗时 |
|------|--------|------|---------|---------|
| B1 | 人类审核门禁简化版 (review-gate.sh) | Kola | 群里收到消息能批准 | **1 小时** |
| B2 | Checklist 系统（只 auto 类型） | Coco | auto 类型 Checklist 正确执行 | **1 小时** |
| B3 | 飞书文档自动创建 | Coco | 任务完成后飞书有 Solution+Report | 2 小时 |
| B4 | Solution 阶段流程 | Kola | 复杂任务先出 Solution | 1 小时 |
| B5 | Screen-monitor 误判修复 | Kola | 正常完成不报"异常退出" | 30 分钟 |
| B6 | Context 周期防护 | Coco | 每 3 步自动健康检查 | 1 小时 |
| B7 | 多引擎 + 降级 | Coco | --engine auto 能工作 | 1 小时 |
| B8 | 人类审核门禁完整版（交互卡片）| Coco | 卡片按钮能点击 | 2 小时 |

---

## 四、避免自欺欺人 — 制度设计

### 4.1 验收三原则

1. **不接受 dry-run 作为完成证据**
   - dry-run 只能证明"语法正确"
   - 完成 = 在真实任务中端到端跑通
   - 每个模块必须附真实运行日志

2. **人类审核是硬门禁，不可跳过**
   - 方案 → 群里发消息 → 你回复"批准" → 才执行
   - 你不回复 → 就等着，不偷偷执行
   - 这是铁律，不管任务大小

3. **完成标准是可观测的**
   - 不是"我觉得完成了"
   - 而是：前端能访问、API 返回 JSON、截图对得上、群里收到通知
   - 每个任务的 Checklist 公开，你能自己验证

### 4.2 Kola 的行为准则更新

```
收到任务:
  1. 判断复杂度 → 选流程（高/中/低）
  2. 高复杂度 → 先出 Solution → 发群 review → 等批准
  3. 出 Plan + Checklist → 发群 review → 等批准
  4. 不准在等批准期间偷偷执行
  5. 批准后 → Execute → 每层 Verify 真跑 → Report → Notify
  6. "完成"的定义：Checklist 每项都有真实结果（不是 dry-run）
```

### 4.3 防偷懒检查清单（Kola 自检）

每次标记任务"完成"前，必须自问：
- [ ] 前端页面真的能打开吗？（不是 tsc 通过就算）
- [ ] API 真的返回正确数据吗？（curl 过了吗）
- [ ] 通知真的发到群里了吗？（内容完整吗）
- [ ] 周军能自己验证吗？（给他的链接/命令能直接用吗）
- [ ] 有真实运行日志吗？（不是 dry-run）

---

## 五、第一个真实验证任务

阶段 A 完成后，用这个任务做端到端验证：

**任务：给 wali-console 添加 "任务详情" 页面**
- Plan: 分 3 个 TODO（API route + 组件 + 页面）
- Checklist: 包含 auto（tsc）+ screenshot（页面截图）+ review（代码评审）
- 全流程：Plan → 你审核 → Execute → L1-L5 验证 → Report → 通知到群

这个任务够小（不需要 Solution），但能验证完整流程。

---

## 六、v1 → v2 变更记录

| 变更 | 原因 |
|------|------|
| P0-2 简化为消息+轮询 | 降低复杂度，交互卡片放 P2-5 |
| 阶段 A 预计 2h → 4h | 留 buffer，"真正跑起来"一定有 bug |
| 新增 Rollback 策略 | 卡住时记录，不硬冲 |
| P1-3 拆分为两阶段 | screenshot/review 依赖前置工作 |

---

**文档状态：✅ 终版，已批准**
**下一步：执行阶段 A**
