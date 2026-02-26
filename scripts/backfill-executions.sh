#!/bin/bash
# Backfill missing execution records from existing data sources
#
# Usage:
#   backfill-executions.sh --dry-run           # Show what would be backfilled
#   backfill-executions.sh --all               # Backfill all missing records
#   backfill-executions.sh --task <task_id>    # Backfill specific task
#
# Data sources (priority order):
#   1. /tmp/event-archive/task-done-*.json — CC completion result
#   2. /tmp/openspec-bg-logs/*.log — CC session logs (last line is JSON)
#   3. /tmp/openspec-bg-logs/*-prompt.txt — Task prompts (contains task_id)

set -eo pipefail

TASK_QUEUE="/root/.openclaw/workspace/task-queue.json"
ARCHIVE_DIR="/tmp/event-archive"
LOG_DIR="/tmp/openspec-bg-logs"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

log_info() { echo -e "${BLUE}[INFO]${NC} $*"; }
log_ok() { echo -e "${GREEN}[OK]${NC} $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*"; }

# Extract task_id from prompt file
extract_task_id_from_prompt() {
    local prompt_file="$1"
    if [ -f "$prompt_file" ]; then
        grep -m1 "task_id:" "$prompt_file" 2>/dev/null | sed 's/.*task_id:\s*//' | tr -d ' \r\n'
    fi
}

# Parse CC result JSON and extract execution data
parse_cc_result() {
    local log_file="$1"
    # Use Python to extract and parse JSON from log file directly
    python3 - "$log_file" << 'PYEOF'
import json
import sys
import re

log_file = sys.argv[1] if len(sys.argv) > 1 else ''

try:
    with open(log_file, 'r', encoding='utf-8') as f:
        content = f.read()

    # Find the last JSON line (CC result)
    json_match = re.search(r'{"type":"result".*}', content)
    if not json_match:
        sys.exit(1)

    data = json.loads(json_match.group())

    # Extract key fields
    result = {
        'status': 'success' if not data.get('is_error', False) else 'failed',
        'duration_ms': data.get('duration_ms', 0),
        'cost_usd': data.get('total_cost_usd', 0),
        'num_turns': data.get('num_turns', 0),
        'model_usage': data.get('modelUsage', {}),
        'result_text': data.get('result', '')[:500],  # Truncate for storage
        'session_id': data.get('session_id', ''),
    }

    # Parse steps from result text
    steps = []
    result_text = data.get('result', '')

    # Extract file references from result
    for line in result_text.split('\n'):
        line = line.strip()
        if not line:
            continue

        # Extract file names mentioned with backticks
        file_match = re.search(r'`([^`]+\.[a-zA-Z0-9]+)`', line)
        if file_match:
            steps.append({
                'name': line[:50],
                'status': 'completed',
                'files': [file_match.group(1)]
            })

    result['steps'] = steps[:10]  # Limit to 10 steps

    # Output as JSON
    print(json.dumps(result))

except Exception as e:
    print(json.dumps({'error': str(e)}), file=sys.stderr)
    sys.exit(1)
PYEOF
}

# Parse task-done JSON file
parse_task_done() {
    local done_file="$1"
    if [ -f "$done_file" ]; then
        python3 - "$done_file" << 'PYEOF'
import json
import sys
done_file = sys.argv[1] if len(sys.argv) > 1 else ''
with open(done_file) as f:
    data = json.load(f)
    print(json.dumps({
        'session': data.get('session', ''),
        'status': data.get('status', ''),
        'exit_code': data.get('exit_code', 0),
        'timestamp': data.get('timestamp', ''),
        'project': data.get('project', ''),
        'type': data.get('type', ''),
    }))
PYEOF
    fi
}

# Create L2 execution record
create_execution_record() {
    local session="$1"
    local task_id="$2"
    local cc_result="$3"
    local started_at="$4"
    local finished_at="$5"

    # Write cc_result to temp file to avoid shell escaping issues
    local tmpfile="/tmp/cc-result-$$.json"
    echo "$cc_result" > "$tmpfile"

    python3 - "$session" "$task_id" "$tmpfile" "$started_at" "$finished_at" << 'PYEOF'
import json
import sys

session = sys.argv[1]
task_id = sys.argv[2]
cc_result_file = sys.argv[3]
started_at = sys.argv[4]
finished_at = sys.argv[5]

with open(cc_result_file) as f:
    cc_result = json.load(f)

# Determine model from modelUsage
model = 'unknown'
model_usage = cc_result.get('model_usage', {})
if model_usage:
    model = list(model_usage.keys())[0] if model_usage else 'unknown'

exec_record = {
    'id': session,
    'name': cc_result.get('result_text', '')[:50] if cc_result.get('result_text') else 'Execution',
    'executor': 'claude-code',
    'executor_icon': '🤖',
    'model': model.lower().replace('claude-', '').replace('-4-5-20251001', ''),
    'state': 'completed' if cc_result.get('status') == 'success' else 'failed',
    'status': cc_result.get('status', 'unknown'),
    'started_at': started_at,
    'finished_at': finished_at,
    'duration_ms': cc_result.get('duration_ms', 0),
    'cost_usd': cc_result.get('cost_usd', 0),
    'retry_of': None,
    'retry_count': 0,
    'error': None,
    'verify_result': None,
    'steps': cc_result.get('steps', []),
    'session_key': session,
    'turns': cc_result.get('num_turns', 0),
}

print(json.dumps(exec_record))
PYEOF
    rm -f "$tmpfile"
}

# Add execution to task in task-queue.json
add_execution_to_task() {
    local task_id="$1"
    local exec_record="$2"
    local dry_run="${3:-false}"

    if [ "$dry_run" = "true" ]; then
        log_info "[DRY-RUN] Would add execution to task $task_id"
        echo "  Execution ID: $(echo "$exec_record" | python3 -c "import json,sys; print(json.load(sys.stdin).get('id',''))")"
        echo "  Duration: $(echo "$exec_record" | python3 -c "import json,sys; d=json.load(sys.stdin); print(str(d.get('duration_ms',0)/1000) + 's')")"
        echo "  Cost: $(echo "$exec_record" | python3 -c "import json,sys; print('$' + str(round(json.load(sys.stdin).get('cost_usd',0), 4)))")"
        return 0
    fi

    # Write exec_record to temp file
    local tmpfile="/tmp/exec-record-$$.json"
    echo "$exec_record" > "$tmpfile"

    python3 - "$task_id" "$tmpfile" << 'PYEOF'
import json
import sys

task_id = sys.argv[1]
exec_record_file = sys.argv[2]
queue_file = '/root/.openclaw/workspace/task-queue.json'

with open(exec_record_file) as f:
    exec_record = json.load(f)

try:
    with open(queue_file) as f:
        data = json.load(f)

    # Find the task
    task = None
    for t in data.get('tasks', []):
        if t.get('id') == task_id:
            task = t
            break

    if not task:
        print(f"Task not found: {task_id}", file=sys.stderr)
        sys.exit(1)

    # Initialize executions if not exists
    if 'executions' not in task:
        task['executions'] = []

    # Check for duplicate (by exec id = session name)
    exec_id = exec_record.get('id', '')
    for existing in task['executions']:
        if existing.get('id') == exec_id or existing.get('session_key') == exec_id:
            print(f"Execution already exists: {exec_id}", file=sys.stderr)
            sys.exit(0)  # Not an error, just skip

    # Add the execution
    task['executions'].append(exec_record)

    # Write back
    with open(queue_file, 'w') as f:
        json.dump(data, f, indent=2, ensure_ascii=False)

    print(f"Added execution {exec_id} to task {task_id}")

except Exception as e:
    print(f"Error: {e}", file=sys.stderr)
    sys.exit(1)
PYEOF
    rm -f "$tmpfile"
}

# Find all sessions that might match a task
find_sessions_for_task() {
    local task_id="$1"
    local sessions=""

    # Method 1: Check prompt files for task_id
    for prompt_file in "$LOG_DIR"/*-prompt.txt; do
        [ -f "$prompt_file" ] || continue
        local found_id
        found_id=$(extract_task_id_from_prompt "$prompt_file")
        if [ "$found_id" = "$task_id" ]; then
            # Extract session name from prompt file name
            local session
            session=$(basename "$prompt_file" -prompt.txt)
            sessions="$sessions $session"
        fi
    done

    echo "$sessions"
}

# Backfill a single task
backfill_task() {
    local task_id="$1"
    local dry_run="${2:-false}"

    log_info "Processing task: $task_id"

    # Find matching sessions
    local sessions
    sessions=$(find_sessions_for_task "$task_id")

    if [ -z "$sessions" ]; then
        log_warn "No sessions found for task: $task_id"
        return 0
    fi

    for session in $sessions; do
        log_info "  Found session: $session"

        local log_file="$LOG_DIR/${session}.log"
        local done_file="$ARCHIVE_DIR/task-done-${session}.json"

        # Check if log file exists
        if [ ! -f "$log_file" ]; then
            log_warn "  Log file not found: $log_file"
            continue
        fi

        # Parse CC result from log
        local cc_result
        cc_result=$(parse_cc_result "$log_file")

        if [ -z "$cc_result" ] || echo "$cc_result" | grep -q '"error"'; then
            log_warn "  Failed to parse CC result from log"
            continue
        fi

        # Extract timestamps
        local started_at finished_at

        # Get timestamp from done file if available
        if [ -f "$done_file" ]; then
            local done_data
            done_data=$(parse_task_done "$done_file")
            finished_at=$(echo "$done_data" | python3 -c "import json,sys; print(json.load(sys.stdin).get('timestamp',''))" 2>/dev/null || echo "")
        fi

        # Calculate started_at from finished_at and duration
        if [ -n "$finished_at" ]; then
            local duration_sec
            duration_sec=$(echo "$cc_result" | python3 -c "import json,sys; print(json.load(sys.stdin).get('duration_ms',0)/1000)" 2>/dev/null || echo "0")

            started_at=$(python3 - "$finished_at" "$duration_sec" << 'PYEOF'
import datetime
import sys
try:
    finished_str = sys.argv[1]
    duration = float(sys.argv[2])
    # Parse ISO format timestamp
    finished = datetime.datetime.fromisoformat(finished_str.replace('Z', '+00:00'))
    started = finished - datetime.timedelta(seconds=duration)
    print(started.strftime('%Y-%m-%dT%H:%M:%SZ'))
except:
    print('')
PYEOF
            )
        fi

        # Fallback: use log file modification time
        if [ -z "$finished_at" ]; then
            finished_at=$(stat -c %Y "$log_file" 2>/dev/null | xargs -I{} date -d "@{}" -u +"%Y-%m-%dT%H:%M:%SZ" || echo "")
        fi
        if [ -z "$started_at" ]; then
            # Estimate started_at from session timestamp in name
            local ts
            ts=$(echo "$session" | grep -oE '[0-9]{10}' | tail -1)
            if [ -n "$ts" ]; then
                started_at=$(date -d "@$ts" -u +"%Y-%m-%dT%H:%M:%SZ" 2>/dev/null || echo "")
            fi
        fi

        # Create execution record
        local exec_record
        exec_record=$(create_execution_record "$session" "$task_id" "$cc_result" "$started_at" "$finished_at")

        if [ -z "$exec_record" ]; then
            log_error "  Failed to create execution record"
            continue
        fi

        # Add to task
        add_execution_to_task "$task_id" "$exec_record" "$dry_run"

        if [ "$dry_run" = "true" ]; then
            log_info "  [DRY-RUN] Would add: $session"
        else
            log_ok "  Added: $session"
        fi
    done
}

# Find tasks that need backfilling
find_tasks_needing_backfill() {
    python3 << 'PYEOF'
import json

with open('/root/.openclaw/workspace/task-queue.json') as f:
    data = json.load(f)

# States that should have execution records
EXECUTED_STATES = ['EXECUTING', 'COMPLETED', 'VERIFY_FAILED', 'BLOCKED', 'NOTIFIED']

for task in data.get('tasks', []):
    task_id = task.get('id', '')
    state = task.get('state', '')
    executions = task.get('executions', [])

    # Skip PROPOSED and PENDING_APPROVAL
    if state in ['PROPOSED', 'PENDING_APPROVAL']:
        continue

    # Check if executions is empty or all executions are pending
    has_completed_exec = any(
        e.get('state') in ['completed', 'success'] or e.get('status') == 'success'
        for e in executions
    )

    # If task is in executed state but has no completed executions
    if state in EXECUTED_STATES and not has_completed_exec:
        print(task_id)
    # Also include tasks with empty executions
    elif not executions and state not in ['PROPOSED', 'PENDING_APPROVAL', 'REGISTERED']:
        print(task_id)
PYEOF
}

# Main
main() {
    local dry_run="false"
    local task_id=""
    local all_tasks="false"

    # Parse arguments
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --dry-run|-n)
                dry_run="true"
                shift
                ;;
            --all|-a)
                all_tasks="true"
                shift
                ;;
            --task|-t)
                task_id="$2"
                shift 2
                ;;
            --help|-h)
                cat << 'EOF'
Backfill execution records from existing data sources

Usage:
  backfill-executions.sh --dry-run           # Show what would be backfilled
  backfill-executions.sh --all               # Backfill all missing records
  backfill-executions.sh --task <task_id>    # Backfill specific task

Options:
  --dry-run, -n    Show what would be done without making changes
  --all, -a        Process all tasks with missing executions
  --task, -t ID    Process only the specified task
  --help, -h       Show this help

Data sources:
  /tmp/event-archive/task-done-*.json  — CC completion results
  /tmp/openspec-bg-logs/*.log          — CC session logs
  /tmp/openspec-bg-logs/*-prompt.txt   — Task prompts (for task_id matching)
EOF
                exit 0
                ;;
            *)
                log_error "Unknown option: $1"
                exit 1
                ;;
        esac
    done

    # Validate arguments
    if [ "$all_tasks" = "true" ] && [ -n "$task_id" ]; then
        log_error "Cannot use --all and --task together"
        exit 1
    fi

    if [ "$all_tasks" = "false" ] && [ -z "$task_id" ]; then
        log_error "Must specify --all or --task <task_id>"
        exit 1
    fi

    log_info "Task queue: $TASK_QUEUE"
    log_info "Archive dir: $ARCHIVE_DIR"
    log_info "Log dir: $LOG_DIR"
    echo ""

    if [ "$dry_run" = "true" ]; then
        log_info "=== DRY RUN MODE - No changes will be made ==="
        echo ""
    fi

    if [ -n "$task_id" ]; then
        backfill_task "$task_id" "$dry_run"
    else
        # Find all tasks needing backfill
        local tasks
        tasks=$(find_tasks_needing_backfill)

        if [ -z "$tasks" ]; then
            log_ok "No tasks need backfilling"
            exit 0
        fi

        log_info "Tasks needing backfill:"
        echo "$tasks" | while read -r tid; do
            echo "  - $tid"
        done
        echo ""

        while IFS= read -r tid; do
            [ -z "$tid" ] && continue
            backfill_task "$tid" "$dry_run"
            echo ""
        done <<< "$tasks"
    fi

    if [ "$dry_run" = "true" ]; then
        log_info "=== DRY RUN COMPLETE ==="
    else
        log_ok "Backfill complete"
    fi
}

main "$@"
