# scripts/ — 瓦力任务引擎 & 验收系统

## 任务生命周期

| 脚本 | 作用 |
|------|------|
| `task-queue.sh` | 任务队列 CRUD 操作 |
| `task-state.sh` | 任务状态机（待办→进行中→完成） |
| `task-guard.sh` | heartbeat 守卫，检查流程合规性 |
| `task-patrol.sh` | 异步任务巡检（cron 5min） |
| `task-complete.sh` | 标记任务/子任务完成 |
| `task-complete-notify.sh` | 完成通知三层防线 |
| `update-task.sh` | 更新任务状态 |
| `auto-register-task.sh` | 自动录入任务 + 刷新看板 |
| `approve-task.sh` | 处理 proposal 确认 |
| `scheduler.js` | 任务调度引擎（状态机 + 并发控制） |
| `pre-check.sh` | 启动前流程合规检查 |
| `gate.sh` | 质量门禁（不可绕过） |
| `wake-ceo.sh` | 任务完成后唤醒 Opus main session |

## 验收验证（四关铁律）

| 脚本 | 对应 | 作用 |
|------|------|------|
| `verify.sh` | 第 1 关 | 自动化验证 |
| `verify-runner.sh` | 第 1 关辅助 | verify 执行器 |
| `final-verify.sh` | 第 2 关 | CEO 最终验收（数据管道端到端） |
| `screenshot-verify.sh` | 第 3 关 | 浏览器截图验证 |
| `parse_verify.py` | 辅助 | 解析 proposal 中的验证规则 |
| `run_verify.py` | 辅助 | 执行验证检查 |
| `e2e-test-pipeline.sh` | 第 4 关 | 端到端管道测试 |

## 部署 & 通知

| 脚本 | 作用 |
|------|------|
| `deploy-frontend.sh` | 前端部署 + 缓存清除 |
| `notify.sh` | 飞书通知 |
| `feishu-webhook.sh` | 飞书私信通知 |
| `daily-report.sh` | 每日任务进展报告 |

## 数据维护

| 脚本 | 作用 |
|------|------|
| `refresh-stats.sh` | 刷新统计数据 |
| `backfill-executions.sh` | 回填缺失执行记录 |
| `auto-backfill.py` | 自动回填 |
