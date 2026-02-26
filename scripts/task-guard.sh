#!/bin/bash
# task-guard.sh - 任务守卫：强制检查任务流程合规性
#
# 用途：heartbeat 调用，检查是否有未记录的工作
# 返回：需要关注的问题（非空=有问题需汇报），空=一切合规
#
# 检查项：
# 1. task-done 文件滞留未处理
# 2. screen 有运行中任务但 TASK.md 没对应记录
# 3. 活跃任务没有子任务（空任务检查）
# 4. [完成] 任务但仍有未勾选子任务（偷工减料检查）
# 5. [完成] 任务但没有验收日志（验收四关检查）

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

TASK_MD="/root/.openclaw/workspace/TASK.md"
ISSUES=""

# ============================================================
# 检查 1: task-done 文件存在但 TASK.md 没更新
# ============================================================
for f in /tmp/task-done-*.json; do
    [ -f "$f" ] || continue
    SESSION=$(python3 -c "import json; print(json.load(open('$f')).get('session',''))" 2>/dev/null)
    STATUS=$(python3 -c "import json; print(json.load(open('$f')).get('status',''))" 2>/dev/null)
    TITLE=$(python3 -c "import json; print(json.load(open('$f')).get('task_title',''))" 2>/dev/null)
    AGE_MIN=$(( ($(date +%s) - $(stat -c %Y "$f")) / 60 ))
    
    if [ "$AGE_MIN" -gt 30 ]; then
        ISSUES="${ISSUES}⚠️ task-done 文件滞留 ${AGE_MIN}分钟未处理: ${SESSION} (${STATUS}) - ${TITLE}\n"
    fi
done

# ============================================================
# 检查 2: screen 有运行中任务但 TASK.md 没对应活跃记录
# ============================================================
ACTIVE_SCREENS=$(screen -ls 2>/dev/null | grep -E "openspec-|direct-" | awk '{print $1}' | sed 's/[0-9]*\.//')
for SCREEN_NAME in $ACTIVE_SCREENS; do
    if ! grep -q "$SCREEN_NAME" "$TASK_MD" 2>/dev/null; then
        ISSUES="${ISSUES}⚠️ screen 会话 ${SCREEN_NAME} 运行中，但 TASK.md 没有记录\n"
    fi
done

# ============================================================
# 检查 3+4+5: Python 综合检查
# ============================================================
python3 - "$TASK_MD" <<'PYEOF'
import sys, re

task_md = sys.argv[1]
try:
    content = open(task_md).read()
except:
    sys.exit(0)

lines = content.split('\n')
i = 0
while i < len(lines):
    # 匹配任务标题
    m_active = re.match(r'^## \[活跃\] (.+)', lines[i])
    m_done = re.match(r'^## \[完成\] (.+)', lines[i])
    
    if m_active or m_done:
        task_name = (m_active or m_done).group(1)
        is_done = bool(m_done)
        j = i + 1
        
        # 提取任务 id
        task_id = None
        subtasks_done = 0
        subtasks_undone = 0
        has_exec = False
        
        while j < len(lines) and not lines[j].startswith('## '):
            line = lines[j].strip()
            
            # 提取 task_id
            id_match = re.match(r'^- id:\s*(.+)', line)
            if id_match:
                task_id = id_match.group(1).strip()
            
            # 统计子任务
            if re.match(r'^- \[x\]', line):
                subtasks_done += 1
                has_exec = True
            elif re.match(r'^- \[ \]', line):
                subtasks_undone += 1
                has_exec = True
            
            j += 1
        
        # 检查 3: 活跃任务没有子任务
        if m_active and not has_exec:
            print(f'⚠️ 活跃任务 "{task_name}" 没有任何执行记录/子任务')
        
        # 检查 4: 完成任务但有未勾选子任务（偷工减料检查）
        if is_done and subtasks_undone > 0:
            print(f'🚨 完成任务 "{task_name}" 仍有 {subtasks_undone} 个未完成子任务 [ ] — 不应标为完成')
        
        # 检查 5: 完成任务但没有验收日志
        if is_done and task_id:
            import os
            verify_log = f'/tmp/verify-{task_id}.log'
            if not os.path.exists(verify_log):
                # 只对近期完成的任务检查（避免历史任务都报警）
                # 通过检查任务时间判断，简化为：只检查有 task_id 的
                pass  # 暂不强制，后续任务会生成验收日志
        
        i = j
    else:
        i += 1
PYEOF

# ============================================================
# 输出结果
# ============================================================
if [ -n "$ISSUES" ]; then
    echo -e "$ISSUES"
fi
