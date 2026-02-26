#!/bin/bash
# daily-report.sh — 每日任务进展报告
# 用法: daily-report.sh [--dry-run]
# 输出: markdown 格式的日报
#
# 由 cron 每天 08:00 触发，生成任务进展日报

export PATH=/root/.nvm/versions/node/v24.10.0/bin:/usr/local/bin:$PATH

SCRIPTS_DIR="/root/.openclaw/workspace/scripts"

# 解析参数
DRY_RUN="false"
if [ "$1" = "--dry-run" ]; then
    DRY_RUN="true"
fi

# 生成报告内容
REPORT=$(python3 - <<'PYEOF'
import json
from datetime import datetime, timedelta

queue_file = "/root/.openclaw/workspace/task-queue.json"

try:
    with open(queue_file, "r", encoding="utf-8") as f:
        data = json.load(f)
except Exception as e:
    print(f"# ❌ 无法读取任务队列: {e}")
    exit(1)

tasks = data.get("tasks", [])

# 计算 yesterday（NOTIFIED 且 finished_at 在过去 24h 内的任务）
now = datetime.utcnow()
yesterday = now - timedelta(hours=24)

# 分类任务
completed = []      # 昨天 NOTIFIED 的
executing = []      # EXECUTING 状态
blocked = []        # BLOCKED 状态
pending_review = [] # PENDING_REVIEW 状态

for t in tasks:
    state = t.get("state", "")

    if state == "NOTIFIED":
        finished_at_str = t.get("finished_at", "")
        if finished_at_str:
            try:
                finished_at = datetime.fromisoformat(finished_at_str.replace("Z", "+00:00")).replace(tzinfo=None)
                if finished_at >= yesterday:
                    completed.append(t)
            except:
                pass
    elif state == "EXECUTING":
        executing.append(t)
    elif state == "BLOCKED":
        blocked.append(t)
    elif state == "PENDING_REVIEW":
        pending_review.append(t)

# 生成报告
today = datetime.now().strftime("%Y-%m-%d")
report = f"# 📊 任务日报 - {today}\n\n"

# 统计
total = len(tasks)
completed_total = len([t for t in tasks if t.get("state") == "NOTIFIED"])
completed_rate = (completed_total / total * 100) if total > 0 else 0

report += f"## 📈 总览\n"
report += f"- 总任务数: {total}\n"
report += f"- 已完成: {completed_total} ({completed_rate:.1f}%)\n"
report += f"- 进行中: {len(executing)}\n"
report += f"- 卡住: {len(blocked)}\n"
report += f"- 待决策: {len(pending_review)}\n\n"

# 1. ✅ 完成的任务
report += f"## ✅ 昨日完成 ({len(completed)})\n"
if completed:
    for t in completed:
        name = t.get("name", t.get("id", "?"))[:40]
        tid = t.get("id", "?")
        report += f"- {name} (`{tid}`)\n"
else:
    report += "_无_\n"
report += "\n"

# 2. 🏃 进行中的任务
report += f"## 🏃 进行中 ({len(executing)})\n"
if executing:
    for t in executing:
        name = t.get("name", t.get("id", "?"))[:40]
        tid = t.get("id", "?")
        priority = t.get("priority", 0)

        # 计算当前 phase 进度
        phases = t.get("phases", [])
        done_phases = len([p for p in phases if p.get("state") == "done"])
        total_phases = len(phases)
        running_phase = next((p for p in phases if p.get("state") in ("pending", "running")), None)

        phase_info = f" [{done_phases}/{total_phases} phases]" if total_phases > 0 else ""
        if running_phase:
            phase_name = running_phase.get("name", running_phase.get("id", "?"))[:20]
            phase_info += f" -> {phase_name}"

        report += f"- **P{priority}** {name} (`{tid}`){phase_info}\n"
else:
    report += "_无_\n"
report += "\n"

# 3. 🔴 卡住的任务
report += f"## 🔴 卡住 ({len(blocked)})\n"
if blocked:
    for t in blocked:
        name = t.get("name", t.get("id", "?"))[:40]
        tid = t.get("id", "?")
        reason = t.get("blocked_reason", "未知原因")[:30]
        report += f"- {name} (`{tid}`) - _{reason}_\n"
else:
    report += "_无_\n"
report += "\n"

# 4. ⏳ 待决策
report += f"## ⏳ 待决策 ({len(pending_review)})\n"
if pending_review:
    for t in pending_review:
        name = t.get("name", t.get("id", "?"))[:40]
        tid = t.get("id", "?")
        report += f"- {name} (`{tid}`)\n"
else:
    report += "_无_\n"
report += "\n"

# 5. 统计 Claude Code 调用次数（从 phases 统计）
claude_count = 0
for t in tasks:
    for p in t.get("phases", []):
        executor = p.get("executor", "")
        if "claude" in executor.lower():
            claude_count += 1

report += f"## 📊 其他统计\n"
report += f"- Claude Code 调用次数: {claude_count}\n"

print(report)
PYEOF
)

# 输出报告
if [ "$DRY_RUN" = "true" ]; then
    echo "$REPORT"
else
    # 发送飞书通知
    echo "$REPORT"
    echo ""
    echo "发送飞书通知..."

    # 调用 notify.sh 发送
    "$SCRIPTS_DIR/notify.sh" "$REPORT"
fi
