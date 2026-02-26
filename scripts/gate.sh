#!/bin/bash
# gate.sh — 质量门禁（不可绕过）
# 用法: gate.sh <task_id> <target_state>
# 返回: 0=通过, 1=拒绝
#
# 在以下脚本开头调用：
#   deploy.sh   → gate.sh $TASK_ID DEPLOYED
#   notify.sh   → gate.sh $TASK_ID NOTIFIED（成功通知）
#   verify.sh   → gate.sh $TASK_ID VERIFIED（验证开始前检查 CODE_DONE）

set -e

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

TASK_ID="$1"
TARGET="$2"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
QUEUE_FILE="/root/.openclaw/workspace/task-queue.json"
VERIFY_DIR="/tmp/verify-results"
WORKSPACE="/root/.openclaw/workspace"

if [ -z "$TASK_ID" ] || [ -z "$TARGET" ]; then
  echo "❌ 用法: gate.sh <task_id> <target_state>" >&2
  exit 1
fi

# 1. 检查任务存在并获取当前状态
CURRENT=$(bash "$SCRIPT_DIR/task-state.sh" get "$TASK_ID" 2>/dev/null)
if [ "$CURRENT" = "NOT_FOUND" ]; then
  echo "❌ 任务 $TASK_ID 不在队列中（未注册）" >&2
  exit 1
fi

# 获取完整任务信息
TASK_JSON=$(python3 << PYEOF
import json
with open('$QUEUE_FILE', 'r') as f:
    d = json.load(f)
task = next((t for t in d.get('tasks', []) if t['id'] == '$TASK_ID'), None)
if task:
    print(json.dumps(task))
else:
    print('{}')
PYEOF
)

# 2. 根据目标状态做额外检查
case "$TARGET" in
  PENDING_APPROVAL)
    # 前置：必须是 PROPOSED
    if [ "$CURRENT" != "PROPOSED" ]; then
      echo "❌ PENDING_APPROVAL 需要 PROPOSED 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    # 前置：检查 proposal 文件存在
    PROPOSAL_PATH=$(python3 -c "import json; t=json.loads('''$TASK_JSON'''); print(t.get('proposal', ''))")
    if [ -z "$PROPOSAL_PATH" ]; then
      echo "❌ 任务未指定 proposal 文件" >&2
      exit 1
    fi
    if [[ "$PROPOSAL_PATH" != /* ]]; then
      PROPOSAL_FULL="$WORKSPACE/$PROPOSAL_PATH"
    else
      PROPOSAL_FULL="$PROPOSAL_PATH"
    fi
    if [ ! -f "$PROPOSAL_FULL" ]; then
      echo "❌ Proposal 文件不存在: $PROPOSAL_FULL" >&2
      exit 1
    fi
    # 检查 verify 块存在
    HAS_VERIFY=$(grep -c "^verify:" "$PROPOSAL_FULL" 2>/dev/null || echo "0")
    if [ "$HAS_VERIFY" -eq 0 ]; then
      echo "❌ Proposal 缺少 verify 块，请运行 generate-proposal.sh 补写" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → PENDING_APPROVAL"
    ;;

  REGISTERED)
    # 前置：必须是 PENDING_APPROVAL（推荐）或 PROPOSED（兼容旧流程）
    if [ "$CURRENT" != "PENDING_APPROVAL" ] && [ "$CURRENT" != "PROPOSED" ]; then
      echo "❌ REGISTERED 需要 PENDING_APPROVAL 或 PROPOSED 状态（当前: $CURRENT）" >&2
      echo "提示: 建议流程 PROPOSED → PENDING_APPROVAL → REGISTERED" >&2
      exit 1
    fi
    # 如果从 PROPOSED 直接进入，给出警告但不阻止（兼容旧流程）
    if [ "$CURRENT" = "PROPOSED" ]; then
      echo "⚠️  警告: 跳过 PENDING_APPROVAL 状态（推荐: PROPOSED → PENDING_APPROVAL → REGISTERED）"
    fi
    # 前置：检查 proposal 文件存在
    PROPOSAL_PATH=$(python3 -c "import json; t=json.loads('''$TASK_JSON'''); print(t.get('proposal', ''))")
    if [ -n "$PROPOSAL_PATH" ]; then
      # proposal 字段可能是相对路径或绝对路径
      if [[ "$PROPOSAL_PATH" != /* ]]; then
        PROPOSAL_FULL="$WORKSPACE/$PROPOSAL_PATH"
      else
        PROPOSAL_FULL="$PROPOSAL_PATH"
      fi
      if [ ! -f "$PROPOSAL_FULL" ]; then
        echo "❌ Proposal 文件不存在: $PROPOSAL_FULL" >&2
        exit 1
      fi
      echo "✅ Proposal 文件检查通过: $PROPOSAL_PATH"
    else
      echo "⚠️  任务未指定 proposal 文件，跳过检查"
    fi
    ;;

  EXECUTING)
    # 前置：检查 proposal 文件里有 verify 块
    PROPOSAL_PATH=$(python3 -c "import json; t=json.loads('''$TASK_JSON'''); print(t.get('proposal', ''))")
    if [ -z "$PROPOSAL_PATH" ]; then
      echo "❌ 任务未指定 proposal 文件，无法检查 verify 块" >&2
      exit 1
    fi

    if [[ "$PROPOSAL_PATH" != /* ]]; then
      PROPOSAL_FULL="$WORKSPACE/$PROPOSAL_PATH"
    else
      PROPOSAL_FULL="$PROPOSAL_PATH"
    fi

    if [ ! -f "$PROPOSAL_FULL" ]; then
      echo "❌ Proposal 文件不存在: $PROPOSAL_FULL" >&2
      exit 1
    fi

    # 检查 proposal 中是否有 verify 块
    # 支持 YAML 格式: verify: 或 verify:\n  type:
    HAS_VERIFY=$(python3 << PYEOF
import re
with open('$PROPOSAL_FULL', 'r') as f:
    content = f.read()

# 检查是否有 verify: 块（YAML front matter 或 markdown 中）
# 格式1: verify: (后面可能有 type: 或 checks:)
# 格式2: verify:\n  type: ...
if re.search(r'^verify:\s*$', content, re.MULTILINE):
    print('yes')
elif re.search(r'^verify:\s*\n\s+type:', content, re.MULTILINE):
    print('yes')
elif re.search(r'verify:\s*\n(\s+)type:', content):
    print('yes')
else:
    print('no')
PYEOF
)

    if [ "$HAS_VERIFY" != "yes" ]; then
      echo "❌ proposal 缺少 verify 块，请补写" >&2
      echo "" >&2
      echo "示例格式:" >&2
      echo "verify:" >&2
      echo "  type: script|http|browser|manual" >&2
      echo "  checks:" >&2
      echo "    - name: 检查名称" >&2
      echo "      run: 命令或脚本" >&2
      echo "      expect: 预期结果" >&2
      exit 1
    fi
    echo "✅ Proposal verify 块检查通过"
    ;;

  VERIFIED)
    # 前置：必须是 CODE_DONE
    if [ "$CURRENT" != "CODE_DONE" ]; then
      echo "❌ 验收需要 CODE_DONE 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    # 检查 verify-results 目录存在且 pass=true
    RESULT_FILE="$VERIFY_DIR/$TASK_ID/result.json"
    if [ ! -f "$RESULT_FILE" ]; then
      echo "❌ 验收结果不存在: $RESULT_FILE（需先运行 verify.sh）" >&2
      exit 1
    fi
    PASS=$(python3 -c "import json; print(json.load(open('$RESULT_FILE')).get('pass', False))")
    if [ "$PASS" != "True" ]; then
      echo "❌ 验收未通过（$RESULT_FILE 中 pass=false）" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → VERIFIED（验收结果 PASS）"
    ;;

  DEPLOYED)
    # 前置：必须是 VERIFIED
    if [ "$CURRENT" != "VERIFIED" ]; then
      echo "❌ 部署需要 VERIFIED 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → DEPLOYED"
    ;;

  NOTIFIED)
    # 前置：必须是 DEPLOYED 或 VERIFIED（needs_deploy=false 时）
    NEEDS_DEPLOY=$(python3 -c "import json; t=json.loads('''$TASK_JSON'''); print(t.get('needs_deploy', False))")
    if [ "$NEEDS_DEPLOY" = "True" ]; then
      if [ "$CURRENT" != "DEPLOYED" ]; then
        echo "❌ 通知需要 DEPLOYED 状态（当前: $CURRENT，needs_deploy=true）" >&2
        exit 1
      fi
    else
      if [ "$CURRENT" != "DEPLOYED" ] && [ "$CURRENT" != "VERIFIED" ]; then
        echo "❌ 通知需要 VERIFIED 或 DEPLOYED 状态（当前: $CURRENT）" >&2
        exit 1
      fi
    fi
    echo "✅ 门禁通过: $TASK_ID → NOTIFIED"
    ;;

  CODE_DONE)
    # 前置：必须是 EXECUTING
    if [ "$CURRENT" != "EXECUTING" ]; then
      echo "❌ CODE_DONE 需要 EXECUTING 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → CODE_DONE"
    ;;

  DEPLOYING)
    # 前置：必须是 VERIFIED
    if [ "$CURRENT" != "VERIFIED" ]; then
      echo "❌ DEPLOYING 需要 VERIFIED 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → DEPLOYING"
    ;;

  PENDING_REVIEW)
    # 前置：必须是 VERIFIED
    if [ "$CURRENT" != "VERIFIED" ]; then
      echo "❌ PENDING_REVIEW 需要 VERIFIED 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → PENDING_REVIEW"
    ;;

  FIXING)
    # 前置：必须是 VERIFY_FAILED
    if [ "$CURRENT" != "VERIFY_FAILED" ]; then
      echo "❌ FIXING 需要 VERIFY_FAILED 状态（当前: $CURRENT）" >&2
      exit 1
    fi
    echo "✅ 门禁通过: $TASK_ID → FIXING"
    ;;

  BLOCKED)
    # BLOCKED 可以从任何状态转入，无需额外检查
    echo "✅ 门禁通过: $TASK_ID → BLOCKED"
    ;;

  *)
    # 其他状态走 task-state.sh 的合法性检查
    echo "✅ 门禁通过: $TASK_ID → $TARGET（状态机检查委托给 task-state.sh）"
    ;;
esac

exit 0
