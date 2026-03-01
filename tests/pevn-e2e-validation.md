# PEVN Agent 军团 — 全链路实战验证

## 测试目标
用一个真实的编码任务走完 PEVN 全流程，每个环节测正例+反例。

## 测试任务
给 wali-console 添加一个 "系统健康检查" 页面（/health），包含：
- 前端组件 `HealthCheck.tsx`
- API 路由 `src/app/api/health/route.ts`
- 检查脚本 `scripts/health-check.sh`

## 测试矩阵

### 1. Plan 管理
- ✅ 正例：创建 plan JSON，API 读取正常
- ❌ 反例：畸形 plan JSON，缺少必填字段

### 2. Context Vault
- ✅ 正例：save checkpoint → restore checkpoint
- ❌ 反例：restore 不存在的 task-id

### 3. Context Guard (3层保护)
- ✅ 正例：save → status 显示 HEALTHY
- ❌ 反例：restore 时 L1/L2 数据不一致

### 4. Batch Runner + Coco 执行
- ✅ 正例：正常执行任务，产出文件
- ❌ 反例：Coco 超时，验证 trap 回调

### 5. Verify Runner
- ✅ 正例：代码正确，验证通过
- ❌ 反例：故意引入 bug，验证失败

### 6. Reflexion Runner
- ✅ 正例：首轮失败 → 反思 → 修复 → 通过
- ❌ 反例：3 轮都失败，正确退出

### 7. Judge (Agent-as-a-Judge)
- ✅ 正例：对好代码评分 ≥ 6.0
- ❌ 反例：对烂代码评分 < 6.0

### 8. Screenshot Verify
- ✅ 正例：页面正常渲染
- ❌ 反例：页面 404

### 9. File Lock
- ✅ 正例：acquire → check → release
- ❌ 反例：两个 agent 同时锁同一文件 → 第二个被拒

### 10. Workspace Manager
- ✅ 正例：create worktree → merge → cleanup
- ❌ 反例：merge 冲突检测

### 11. Budget Manager
- ✅ 正例：set budget → record → check ok
- ❌ 反例：超预算检测 → 退出码 2

### 12. Event Bus + 通知
- ✅ 正例：任务完成 → 群通知卡片
- ❌ 反例：event-daemon 宕机 → task-done 文件积压

### 13. Coco Wrapper
- ✅ 正例：正常完成 → task-done 文件 + 通知
- ❌ 反例：超时退出 → trap 仍写 task-done
