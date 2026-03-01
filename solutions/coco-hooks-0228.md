# Proposal: 集成 Coco Hooks 到任务体系

## 任务信息
- **ID:** coco-hooks-0228
- **优先级:** P0
- **来源:** 周军 02-28

## 背景
Coco (Codebase Copilot) 支持 Hooks 机制 — 在生命周期事件（stop/subagent_stop/post_tool_use/user_prompt_submit）触发用户自定义 shell 命令。我们要把这个能力集成到瓦力任务体系中。

## 方案

### 核心 Hook 脚本: `coco-task-hook.sh`

一个统一的 hook 脚本，通过环境变量 `TASK_ID` 获取当前任务 ID，在不同事件触发时执行不同操作：

#### 1. `stop` / `subagent_stop` 事件
- 发飞书 webhook 通知："Coco 任务 {task_id} 已完成"
- 写入 `/tmp/task-done-{task_id}.json`（供 heartbeat 巡检）
- 记录到 `memory/YYYY-MM-DD.md`

#### 2. `post_tool_use` 事件（可选）
- 记录关键工具调用日志（如文件编辑操作）

### Coco 配置

```yaml
hooks:
  - type: command
    command: 'TASK_ID=${TASK_ID:-unknown} /root/.openclaw/workspace/scripts/coco-task-hook.sh'
    matchers:
      - event: stop
      - event: subagent_stop
```

### 使用方式

启动 Coco 任务时设置环境变量：
```bash
TASK_ID=coco-hooks-0228 coco "你的任务描述"
```

或者在 coco 的项目配置中设置。

## 产出物
1. `/root/.openclaw/workspace/scripts/coco-task-hook.sh` — 核心 hook 脚本
2. Coco hooks 配置示例（YAML）
3. 更新 TOOLS.md 记录 Coco Hooks 集成方式

## 验证方案
1. 配置 hooks 后启动 coco，完成一个简单任务
2. 确认飞书 webhook 收到通知
3. 确认 `/tmp/task-done-*.json` 文件生成
4. 确认日志记录正确
