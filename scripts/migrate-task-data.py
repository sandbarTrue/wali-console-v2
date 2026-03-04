#!/usr/bin/env python3
"""历史任务数据迁移 — 补充 workflow_phase + 关联文件 + 去重 title/name"""
import json
import os
import sys

TASK_QUEUE = '/root/.openclaw/workspace/task-queue.json'
WALI_DIR = '/root/.openclaw/workspace/wali-console'
WORKSPACE = '/root/.openclaw/workspace'

DRY_RUN = '--dry-run' in sys.argv

def find_file(relative_path, bases=None):
    """Check if a file exists under known base dirs."""
    if not relative_path or not isinstance(relative_path, str):
        return None
    bases = bases or [WALI_DIR, WORKSPACE]
    for b in bases:
        full = os.path.join(b, relative_path)
        if os.path.exists(full):
            return full
    return None

def infer_workflow_phase(task):
    """Infer workflow phase from existing data."""
    has_verify = bool(task.get('verify_report') or task.get('verify_result') or task.get('screenshot_result'))
    has_exec = bool(task.get('executions'))
    has_solution = bool(task.get('solution'))
    has_proposal = bool(task.get('proposal'))
    state = task.get('state', task.get('status', ''))

    if state in ('VERIFIED', 'done', 'completed', 'notified'):
        return 'done'
    if has_verify:
        return 'verified'
    if has_exec:
        return 'executed'
    if state in ('active', 'executing'):
        return 'executing'
    if has_solution:
        return 'solution'
    if state in ('PROPOSED',):
        return 'solution'  # proposed = at least past proposal
    if has_proposal:
        return 'proposal'
    if state in ('PENDING_APPROVAL', 'PENDING_FINAL_REVIEW'):
        return 'proposal'
    return 'created'

def find_solution_file(task_id):
    """Try to find a solution file for a task."""
    candidates = [
        f'solutions/{task_id}.md',
        f'solutions/{task_id}-solution.md',
    ]
    for c in candidates:
        if find_file(c):
            return c
    return None

def find_testcase_file(task_id):
    """Try to find a testcase file for a task."""
    candidates = [
        f'testcases/{task_id}.md',
        f'testcases/{task_id}-testcase.md',
    ]
    for c in candidates:
        if find_file(c):
            return c
    return None

def find_coco_prompt_file(task_id):
    """Try to find a coco prompt file for a task."""
    candidates = [
        f'prompts/{task_id}.md',
        f'prompts/{task_id}-prompt.md',
    ]
    for c in candidates:
        if find_file(c):
            return c
    return None

def normalize_title(task):
    """Ensure task has a title field."""
    if not task.get('title'):
        task['title'] = task.get('name', task.get('id', 'Untitled'))

def normalize_state(task):
    """Normalize state field - keep both state and status for compat."""
    state = task.get('state', task.get('status', 'waiting'))
    # Map old uppercase states to lowercase
    state_map = {
        'COMPLETED': 'done',
        'VERIFIED': 'done',
        'PROPOSED': 'proposed',
        'PENDING_APPROVAL': 'pending_approval',
        'PENDING_FINAL_REVIEW': 'pending_final_review',
    }
    task['state'] = state_map.get(state, state)
    task['status'] = task['state']

def main():
    with open(TASK_QUEUE, 'r', encoding='utf-8') as f:
        data = json.load(f)

    tasks = data.get('tasks', [])
    print(f'总任务: {len(tasks)}')

    stats = {
        'phase_set': 0,
        'title_fixed': 0,
        'state_normalized': 0,
        'solution_found': 0,
        'testcase_found': 0,
        'proposal_missing': 0,
    }

    for task in tasks:
        tid = task.get('id', '?')

        # 1. Normalize title
        if not task.get('title'):
            normalize_title(task)
            stats['title_fixed'] += 1

        # 2. Normalize state
        old_state = task.get('state', '')
        normalize_state(task)
        if old_state != task['state']:
            stats['state_normalized'] += 1

        # 3. Ensure source exists
        if not task.get('source'):
            task['source'] = '未知'

        # 4. Ensure created_at exists
        if not task.get('created_at'):
            task['created_at'] = '2026-02-27T00:00:00+08:00'

        # 5. Find solution file
        if not task.get('solution'):
            sol = find_solution_file(tid)
            if sol:
                task['solution'] = sol
                stats['solution_found'] += 1

        # 6. Find testcase file
        if not task.get('testcase'):
            tc = find_testcase_file(tid)
            if tc:
                task['testcase'] = tc
                stats['testcase_found'] += 1

        # 7. Find coco prompt file
        if not task.get('coco_prompt'):
            prompt = find_coco_prompt_file(tid)
            if prompt:
                task['coco_prompt'] = prompt

        # 8. Infer workflow_phase
        task['workflow_phase'] = infer_workflow_phase(task)
        stats['phase_set'] += 1

        # 9. Check proposal file exists
        if task.get('proposal') and not find_file(task['proposal']):
            stats['proposal_missing'] += 1

    # Print stats
    from collections import Counter
    phases = Counter(t.get('workflow_phase', '?') for t in tasks)

    print(f'\n迁移统计:')
    print(f'  workflow_phase 设置: {stats["phase_set"]}')
    print(f'  title 修复: {stats["title_fixed"]}')
    print(f'  state 规范化: {stats["state_normalized"]}')
    print(f'  solution 关联: {stats["solution_found"]}')
    print(f'  testcase 关联: {stats["testcase_found"]}')
    print(f'  proposal 文件缺失: {stats["proposal_missing"]}')
    print(f'\n阶段分布:')
    for phase, count in sorted(phases.items(), key=lambda x: -x[1]):
        print(f'  {phase}: {count}')

    if DRY_RUN:
        print('\n[DRY RUN] 未写入文件')
    else:
        with open(TASK_QUEUE, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print(f'\n✅ 已写入 {TASK_QUEUE}')

if __name__ == '__main__':
    main()
