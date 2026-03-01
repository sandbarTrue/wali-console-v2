# CODING_STANDARDS.md — PEVN 编码规范

> 从 PEVN A/B 评测中提炼，2026-03-01 确立
> 适用于所有 Agent（Coco/Claude Code/Kola）在本仓库的编码工作

---

## 一、通用原则

1. **可运行优先**：所有提交的代码必须通过 `bash -n`（shell）或 `tsc --noEmit`（TypeScript）
2. **一个函数做一件事**：函数超过 50 行就该拆分
3. **失败要大声**：错误不能静默吞掉，必须有明确的日志和退出码
4. **自带文档**：公共函数必须有注释说明用途、参数、返回值

---

## 二、Shell 脚本规范

### 2.1 文件头

```bash
#!/usr/bin/env bash
# <script-name>.sh — 一句话说明功能
# 用法: bash scripts/<script-name>.sh [参数]
set -euo pipefail
```

- **必须 `set -euo pipefail`**（不只是 `set -e`）
  - `-e`：命令失败立即退出
  - `-u`：未定义变量报错（防止拼写错误引发静默 bug）
  - `-o pipefail`：管道中任意命令失败则整个管道失败

### 2.2 日志系统

统一使用彩色分级日志：

```bash
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
log_info()    { echo -e "${BLUE}[INFO]${NC}   $*"; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $*"; }
log_warn()    { echo -e "${YELLOW}[WARN]${NC}  $*"; }
log_error()   { echo -e "${RED}[ERROR]${NC}  $*" >&2; }
die()         { log_error "$*"; exit 1; }
```

### 2.3 参数解析

- 参数超过 2 个时，必须用 `--key value` 格式（不用位置参数）
- 必须有 `usage()` 函数和 `-h/--help` 支持
- 参数解析推荐独立函数 `parse_args()`

```bash
usage() {
  cat <<EOF
用法: $(basename "$0") --todos <file> --project <dir> [选项]

必选:
  --todos <file>     TODO 列表
  --project <dir>    项目目录

可选:
  --dry-run          只分析，不执行
  -h, --help         显示帮助
EOF
}
```

### 2.4 错误处理

- 所有外部命令调用必须检查返回值
- 环境变量必须用 `${VAR:-default}` 安全引用
- 文件/目录存在性必须在使用前检查

```bash
[[ -f "$FILE" ]] || die "文件不存在: $FILE"
[[ -d "$DIR" ]]  || die "目录不存在: $DIR"
command -v jq >/dev/null 2>&1 || die "缺少依赖: jq"
```

### 2.5 输出规范

- 成功操作用 `✅` 前缀
- 失败操作用 `❌` 前缀
- 长流程用步骤编号：`[1/5] 检查依赖...`

---

## 三、TypeScript/React 规范

### 3.1 类型定义

- **所有 API 接口必须有完整的 TypeScript 类型定义**
- 类型用 `export type` 导出，放在文件顶部
- 禁止 `any`，确有需要用 `unknown` + 类型守卫

```typescript
export type PlanStep = {
  id: string;
  name: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  dependsOn?: string[];
};

export type Plan = {
  taskId: string;
  steps: PlanStep[];
  createdAt: number;
};
```

### 3.2 API Route 规范

- 必须处理以下 HTTP 状态码：
  - `400` — 参数校验失败
  - `404` — 资源不存在
  - `409` — 资源冲突（如重复创建）
  - `500` — 服务器内部错误
- 所有 route 必须有 try/catch 包裹
- 错误响应统一格式：`{ error: string, details?: string }`

```typescript
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    if (!body.taskId) {
      return NextResponse.json({ error: 'missing_taskId' }, { status: 400 });
    }
    // ...
  } catch (e) {
    return NextResponse.json(
      { error: 'internal_error', details: String(e) },
      { status: 500 }
    );
  }
}
```

### 3.3 React 组件

- 一个文件一个组件
- Props 用 `type` 定义，不用 `interface`
- 组件文件名用 PascalCase：`AgentStatusPanel.tsx`
- 超过 200 行考虑拆分子组件

### 3.4 导入顺序

```typescript
// 1. React/Next.js
import { useState, useEffect } from 'react';
import { NextRequest, NextResponse } from 'next/server';

// 2. 第三方库
import { format } from 'date-fns';

// 3. 内部模块（相对路径）
import { Plan } from '@/types';
import { Card } from '@/components/Card';
```

---

## 四、Node.js (event-daemon.js 等) 规范

### 4.1 配置管理

- 环境变量用封装函数读取，不直接 `process.env.XXX`
- 提供默认值和类型转换

```javascript
function parseBoolEnv(name, defaultValue) {
  const v = process.env[name];
  if (v == null) return defaultValue;
  return !['0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase());
}
```

### 4.2 常量定义

- 事件类型、端口号等用 `const` + 对象定义
- 不允许魔法字符串散落在代码中

```javascript
const EVENT_TYPES = {
  TASK_CREATED: 'task.created',
  TASK_UPDATED: 'task.updated',
  PLAN_GENERATED: 'plan.generated',
  // ...
};
```

---

## 五、Git 规范

### 5.1 分支命名

- `main` — 主分支，保持可用
- `feat/<name>` — 新功能
- `fix/<name>` — Bug 修复
- `refactor/<name>` — 重构

### 5.2 Commit 消息

```
<type>: <subject>

<body>
```

类型：
- `feat` — 新功能
- `fix` — Bug 修复
- `refactor` — 重构（不改变功能）
- `docs` — 文档
- `chore` — 构建/工具变更

示例：
```
feat: add batch-runner with dependency-aware scheduling

- Topological sort for task dependencies
- Parallel execution within same wave
- Colored logging with progress tracking
```

### 5.3 提交前检查

```bash
# Shell 语法
bash -n scripts/*.sh

# TypeScript 编译
npx tsc --noEmit

# E2E 测试
bash scripts/e2e-test-pipeline.sh
```

---

## 六、目录结构

```
wali-console/
├── config/              # 配置文件（JSON）
│   ├── agent-priority.json
│   ├── policy-rules.json
│   └── checklist-templates.json
├── plans/               # Plan JSON 文件
├── proposals/           # 任务提案（markdown）
├── scripts/             # Shell 脚本 + Node.js 脚本
│   ├── batch-runner.sh
│   ├── vault.sh
│   ├── verify.sh
│   ├── verify-runner.sh
│   ├── gate.sh
│   ├── install-*.sh
│   ├── start.sh
│   └── scheduler.js
├── server/              # 后端服务
│   └── event-daemon.js
├── src/                 # Next.js 前端
│   ├── app/api/         # API Routes
│   └── components/      # React 组件
├── vault/               # Context Vault 存储
├── solutions/           # 方案文档
└── CODING_STANDARDS.md  # 本文件
```

---

## 七、Agent 编码约定

### 7.1 Coco 任务 Prompt 模板

```
# Task: <任务名>

## 背景
<上下文>

## 要求
1. <具体要求>
2. ...

## 编码规范
遵循 CODING_STANDARDS.md:
- Shell: set -euo pipefail + 彩色日志 + usage()
- TypeScript: 完整类型定义 + try/catch + 状态码处理
- 提交前: bash -n + tsc --noEmit

## 验收标准
1. <可验证的测试命令>
2. ...
```

### 7.2 模型分工（2026-03-01 确立）

| 模型 | 用途 |
|------|------|
| **GPT-5.2** | 所有编码任务（默认） |
| **Gemini-3-Pro** | 截图验证、视觉相关任务 |

---

*本规范随项目演进持续更新。*
