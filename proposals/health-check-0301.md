# 系统健康检查页面

**Date:** 2026-03-01
**Task ID:** health-check-0301
**Type:** feature
**Source:** 周军 03-01

## Intent

给 wali-console 添加系统健康检查页面（/health），实时展示 event-daemon、前端服务、Vault 等组件的运行状态。

## Scope

### In Scope
- `scripts/health-check.sh` — 检查各服务状态的 Shell 脚本
- `src/app/api/health/route.ts` — 健康检查 API
- `src/components/HealthCheck.tsx` — 前端组件（绿灯/红灯）
- `src/app/health/page.tsx` — 页面路由

### Out of Scope
- 告警通知（已有 event-daemon 通知机制）
- 历史状态存储

## Approach

### 文件变更
- `scripts/health-check.sh` — 新建，检查 event-daemon(:3850)、前端(:3800)、vault 目录
- `src/app/api/health/route.ts` — 新建，调用 health-check.sh 返回 JSON
- `src/components/HealthCheck.tsx` — 新建，状态卡片 + 自动刷新
- `src/app/health/page.tsx` — 新建，引用 HealthCheck 组件
- `src/components/Sidebar.tsx` — 修改，添加健康检查入口
- `src/types/index.ts` — 修改，添加 HealthStatus 类型

## Tasks

- [ ] 创建 health-check.sh（检查 event-daemon、前端、vault）
- [ ] 创建 health API route
- [ ] 创建 HealthCheck 组件
- [ ] 集成到 Sidebar

## Risks

- health-check.sh 执行超时可能阻塞 API（设超时 5s）

## verify

```yaml
verify:
  type: script
  checks:
    - name: "Shell 语法检查"
      run: "bash -n scripts/health-check.sh"
      expect: "exit code 0"
    - name: "TypeScript 编译"
      run: "npx tsc --noEmit"
      expect: "exit code 0"
    - name: "health-check.sh 可执行"
      run: "bash scripts/health-check.sh"
      expect: "exit code 0"
    - name: "E2E 不回归"
      run: "bash scripts/e2e-test-pipeline.sh"
      expect: "E2E_PASS"
```
