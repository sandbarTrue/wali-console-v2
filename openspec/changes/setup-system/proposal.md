# wali-console 安装系统 — 提案

## PRD

### 做什么
为 wali-console 创建完整的安装/初始化系统，让任何 OpenClaw 实例一键接入瓦力任务管理体系。

### 为什么
- 当前所有配置靠手动，新机器无法快速接入
- 27 个脚本没有与 OpenClaw 打通（不在 TOOLS.md、没有 Skill）
- console-hub 已被合并但旧进程还在跑，需要统一管理

### Scope
1. `setup-agent.sh` — Agent 侧安装（数据采集 + 任务系统 + Skill + TOOLS.md）
2. `setup-console.sh` — 管理端安装（前端 + Hub 后端）
3. `setup-all.sh` — 单机模式（管理端 + Agent 一起装）
4. `skill/SKILL.md` — OpenClaw Skill 定义
5. `templates/tools-snippet.md` — TOOLS.md 追加模板

### 不做什么
- 不改现有脚本逻辑
- 不改前端代码
- 不迁移数据

---

## 技术方案

### 目录结构变更

```
wali-console/
├── setup-agent.sh        ← 新增
├── setup-console.sh      ← 新增  
├── setup-all.sh          ← 新增
├── skill/                ← 新增
│   └── SKILL.md
├── templates/            ← 新增
│   ├── tools-snippet.md
│   ├── console.yaml.tpl
│   └── connector.yaml.tpl
└── ... (现有文件不动)
```

### setup-agent.sh 详细设计

```bash
#!/bin/bash
# 1. 检测环境
#    - Node.js 版本
#    - OpenClaw workspace 路径（OPENCLAW_WORKSPACE 或 ~/.openclaw/workspace）
#    - 是否已安装过（幂等检查）

# 2. 安装 Skill
#    - 创建 $WORKSPACE/skills/wali-task-engine/
#    - 软链接或复制 SKILL.md
#    - SKILL.md 内引用 wali-console/scripts/ 的绝对路径

# 3. 更新 TOOLS.md
#    - 检查是否已有 "## 瓦力任务系统" 段落
#    - 没有则追加 templates/tools-snippet.md 内容
#    - 替换 {{SCRIPTS_DIR}} 为实际路径

# 4. 配置 Connector（可选，如果有远程 Hub）
#    - 交互式填写 Hub 地址/token
#    - 生成 connector.yaml

# 5. 启动后台服务
#    - stats-collector（screen: wali-collector）
#    - event-daemon（screen: wali-daemon）
#    - connector（screen: wali-connector，如果配置了 Hub）

# 6. 注册 cron
#    - task-patrol 每 5 分钟
#    - @reboot 自启动

# 7. 验证
#    - 检查 Skill 文件存在
#    - 检查 TOOLS.md 已更新
#    - 检查 screen 进程运行中
#    - 检查 cron 已注册
```

### skill/SKILL.md 设计

描述触发条件：当需要创建任务、更新任务状态、执行验收、查看任务队列时使用此 skill。
包含每个脚本的用途、参数、示例。

### templates/tools-snippet.md 设计

```markdown
## 瓦力任务系统（wali-console）

### 铁律
- 任何新任务必须通过 auto-register-task.sh 添加
- 任务完成前必须跑 verify.sh（第1关）+ final-verify.sh（第2关）
- 部署后必须跑 screenshot-verify.sh（第3关）
- task-guard.sh 每次 heartbeat 自动检查合规性

### 快速命令
- 添加任务: `bash {{SCRIPTS_DIR}}/auto-register-task.sh <任务名>`
- 更新状态: `bash {{SCRIPTS_DIR}}/update-task.sh <task_id> <done|failed>`
- 验收: `bash {{SCRIPTS_DIR}}/verify.sh <task_id>`
- 最终验收: `bash {{SCRIPTS_DIR}}/final-verify.sh <task_id>`
- 查看队列: `bash {{SCRIPTS_DIR}}/task-queue.sh list`
```

---

## 验证方案

### 安装验证
1. `setup-agent.sh` 执行无报错
2. `ls $WORKSPACE/skills/wali-task-engine/SKILL.md` 存在
3. `grep "瓦力任务系统" $WORKSPACE/TOOLS.md` 有输出
4. `screen -ls | grep wali-` 显示相关进程
5. `crontab -l | grep task-patrol` 有注册

### 功能验证
1. OpenClaw 新 session 启动后，TOOLS.md 中能看到任务系统规则
2. 触发任务相关对话时，能正确加载 Skill
3. `auto-register-task.sh` 能成功添加任务
4. `verify.sh` 能正常执行验收

### 幂等验证
1. 重复执行 `setup-agent.sh` 不会重复追加 TOOLS.md
2. 重复执行不会创建重复 cron
3. 重复执行不会启动重复 screen 进程
