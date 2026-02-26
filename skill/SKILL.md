# wali-task-engine — 瓦力任务管理系统

## 触发条件
当需要创建/更新/查询任务、执行验收、检查任务队列、部署前端时使用此 Skill。

## 脚本目录
所有脚本位于 `{{SCRIPTS_DIR}}`（安装时替换为实际路径）。

## 任务生命周期

### 添加任务
```bash
bash {{SCRIPTS_DIR}}/auto-register-task.sh "任务名称"
```
自动录入到 task-queue.json + 刷新看板。

### 查看任务队列
```bash
bash {{SCRIPTS_DIR}}/task-queue.sh list
```

### 更新任务状态
```bash
bash {{SCRIPTS_DIR}}/update-task.sh <task_id> <done|failed>
```

### 标记任务完成
```bash
bash {{SCRIPTS_DIR}}/task-complete.sh <task_id>
```
自动触发通知 + 看板更新。

### 审批 Proposal
```bash
bash {{SCRIPTS_DIR}}/approve-task.sh <task_id>
```

## 验收四关（必须按顺序执行）

### 第 1 关：自动化验证
```bash
bash {{SCRIPTS_DIR}}/verify.sh <task_id>
```
运行自动化测试用例。

### 第 2 关：数据管道验证
```bash
bash {{SCRIPTS_DIR}}/final-verify.sh <task_id>
```
端到端验证：collector → stats.json → 远端 → 前端。

### 第 3 关：浏览器截图验证
```bash
bash {{SCRIPTS_DIR}}/screenshot-verify.sh <task_id>
```
用 browser tool 截图确认页面渲染正确。

### 第 4 关：端到端测试
```bash
bash {{SCRIPTS_DIR}}/e2e-test-pipeline.sh <task_id>
```

## 质量门禁

### 启动前检查
```bash
bash {{SCRIPTS_DIR}}/pre-check.sh <task_id>
```
没有 proposal 文件会拒绝启动 Claude Code。

### 质量门禁（不可绕过）
```bash
bash {{SCRIPTS_DIR}}/gate.sh <task_id>
```

### Heartbeat 守卫
```bash
bash {{SCRIPTS_DIR}}/task-guard.sh
```
每次 heartbeat 自动检查流程合规性。有输出 = 有问题必须修。

## 调度引擎
```bash
node {{SCRIPTS_DIR}}/scheduler.js
```
任务状态机 + 并发控制。

## 部署 & 通知

### 前端部署
```bash
bash {{SCRIPTS_DIR}}/deploy-frontend.sh
```

### 飞书通知
```bash
bash {{SCRIPTS_DIR}}/notify.sh "消息内容"
bash {{SCRIPTS_DIR}}/feishu-webhook.sh "消息内容"
```

### 唤醒 CEO
```bash
bash {{SCRIPTS_DIR}}/wake-ceo.sh
```
任务完成后唤醒 Opus main session。

## 铁律
1. **任何新任务** → 必须用 `auto-register-task.sh` 添加
2. **完成前** → 必须跑 `verify.sh` + `final-verify.sh`
3. **部署后** → 必须跑 `screenshot-verify.sh`
4. **task-guard.sh 报问题** → 必须立即修复，不分时段
