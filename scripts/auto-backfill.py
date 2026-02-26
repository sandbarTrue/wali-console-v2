#!/usr/bin/env python3
"""
Auto-backfill execution record to task-queue.json.
Called by run.sh after CC completion.

Environment variables:
  TASK_ID: The task ID to update
  LOG_FILE: Path to the CC log file
  SESSION_NAME: The session name
  PROJECT_PATH: The project path
"""

import json
import os
import re
import sys
from datetime import datetime, timedelta

def main():
    task_id = os.environ.get('TASK_ID', '')
    log_file = os.environ.get('LOG_FILE', '')
    session = os.environ.get('SESSION_NAME', '')
    project = os.environ.get('PROJECT_PATH', '')
    queue_file = '/root/.openclaw/workspace/task-queue.json'
    
    if not all([log_file, session, task_id]):
        print("[auto-backfill] Missing required env vars, skipping")
        return
    
    try:
        # Read log and find CC result JSON
        with open(log_file, 'r', encoding='utf-8') as f:
            log_content = f.read()
        
        # Find the last JSON line (CC result)
        json_match = re.search(r'{"type":"result".*}', log_content)
        if not json_match:
            print("[auto-backfill] No CC result JSON found in log")
            return
        
        cc_data = json.loads(json_match.group())
        
        # Extract model name
        model = 'unknown'
        model_usage = cc_data.get('modelUsage', {})
        if model_usage:
            model = list(model_usage.keys())[0].lower()
            model = model.replace('claude-', '').replace('-4-5-20251001', '')
        
        # Calculate timestamps
        finished_at = datetime.now().strftime('%Y-%m-%dT%H:%M:%SZ')
        duration_sec = cc_data.get('duration_ms', 0) / 1000
        started_at_dt = datetime.now() - timedelta(seconds=duration_sec)
        started_at = started_at_dt.strftime('%Y-%m-%dT%H:%M:%SZ')
        
        # Parse steps from result - extract file references
        steps = []
        result_text = cc_data.get('result', '')
        for line in result_text.split('\n')[:20]:
            line = line.strip()
            if not line:
                continue
            # Look for file patterns with extensions
            file_match = re.search(r'`([^`]+\.[a-zA-Z0-9]+)`', line)
            if file_match:
                steps.append({
                    'name': line[:50],
                    'status': 'completed',
                    'files': [file_match.group(1)]
                })
        
        # Create execution record
        status = 'success' if not cc_data.get('is_error', False) else 'failed'
        exec_record = {
            'id': session,
            'name': result_text[:50] if result_text else 'Execution',
            'executor': 'claude-code',
            'executor_icon': '🤖',
            'model': model,
            'state': 'completed' if status == 'success' else 'failed',
            'status': status,
            'started_at': started_at,
            'finished_at': finished_at,
            'duration_ms': cc_data.get('duration_ms', 0),
            'cost_usd': cc_data.get('total_cost_usd', 0),
            'retry_of': None,
            'retry_count': 0,
            'error': None,
            'verify_result': None,
            'steps': steps[:10],
            'session_key': session,
            'turns': cc_data.get('num_turns', 0),
        }
        
        # Read task queue
        with open(queue_file, 'r', encoding='utf-8') as f:
            queue_data = json.load(f)
        
        # Find task and add execution
        for task in queue_data.get('tasks', []):
            if task.get('id') == task_id:
                if 'executions' not in task:
                    task['executions'] = []
                
                # Check for duplicate
                exists = any(e.get('id') == session for e in task['executions'])
                if not exists:
                    task['executions'].append(exec_record)
                    print(f"[auto-backfill] Added execution {session} to task {task_id}")
                else:
                    print(f"[auto-backfill] Execution {session} already exists")
                break
        else:
            print(f"[auto-backfill] Task {task_id} not found")
            return
        
        # Write back
        with open(queue_file, 'w', encoding='utf-8') as f:
            json.dump(queue_data, f, indent=2, ensure_ascii=False)
        
        print("[auto-backfill] Task queue updated successfully")
        
    except Exception as e:
        print(f"[auto-backfill] Error: {e}", file=sys.stderr)

if __name__ == '__main__':
    main()
