#!/usr/bin/env bash
# feishu-doc-sync.sh — 全自动同步本地 md 到飞书文档 + 回填 URL
#
# 用法: bash scripts/feishu-doc-sync.sh <task_id> <stage> <file_path> [owner_open_id]
#   stage: proposal | solution | testcase | verify | prompt
#   owner_open_id: 可选，飞书文档 owner；不传则 lark_manager 默认转给 USER.md 配置的用户
#
# 例: bash scripts/feishu-doc-sync.sh health-check-0301 proposal proposals/health-check-0301.md ou_xxx

set -euo pipefail

TASK_ID="${1:?Usage: feishu-doc-sync.sh <task_id> <stage> <file_path> [owner_open_id]}"
STAGE="${2:?Missing stage: proposal|solution|testcase|verify|prompt}"
FILE_PATH="${3:?Missing file path}"
OWNER_OPEN_ID="${4:-}"

WORKSPACE="/root/.openclaw/workspace"
WALI_DIR="${WORKSPACE}/wali-console"
LARK_MANAGER="${WORKSPACE}/skills/lark-manager/scripts/lark_manager.js"
TASK_QUEUE="${WORKSPACE}/task-queue.json"

# 解析文件路径
if [[ ! "$FILE_PATH" = /* ]]; then
  # 相对路径：先找 wali-console 下，再找 workspace 下
  if [[ -f "${WALI_DIR}/${FILE_PATH}" ]]; then
    FILE_PATH="${WALI_DIR}/${FILE_PATH}"
  elif [[ -f "${WORKSPACE}/${FILE_PATH}" ]]; then
    FILE_PATH="${WORKSPACE}/${FILE_PATH}"
  fi
fi

if [[ ! -f "$FILE_PATH" ]]; then
  echo "[feishu-doc-sync] ⚠️ 文件不存在: ${FILE_PATH}，跳过同步"
  exit 0
fi

# 阶段名映射
declare -A STAGE_LABEL=(
  [proposal]="Proposal"
  [solution]="Solution（解决方案）"
  [testcase]="Test Case（测试用例）"
  [verify]="验收报告"
  [prompt]="Coco Prompt"
)

# task-queue.json 字段映射
declare -A STAGE_FIELD=(
  [proposal]="proposal_feishu_url"
  [solution]="solution_feishu_url"
  [testcase]="testcase_feishu_url"
  [verify]="verify_feishu_url"
  [prompt]="coco_prompt_feishu_url"
)

LABEL="${STAGE_LABEL[$STAGE]:-$STAGE}"
FIELD="${STAGE_FIELD[$STAGE]:-${STAGE}_feishu_url}"

# 读取任务标题
TASK_TITLE=$(python3 -c "
import json
with open('${TASK_QUEUE}') as f:
    d = json.load(f)
for t in d.get('tasks', []):
    if t.get('id') == '${TASK_ID}':
        print(t.get('title', t.get('name', '${TASK_ID}')))
        break
" 2>/dev/null || echo "$TASK_ID")

DOC_TITLE="[PEVN] ${TASK_TITLE} — ${LABEL}"

echo "[feishu-doc-sync] 📄 创建飞书文档: ${DOC_TITLE}"
echo "[feishu-doc-sync] 📁 源文件: ${FILE_PATH}"

# 构建 lark_manager 命令
CMD="node ${LARK_MANAGER} create --title \"${DOC_TITLE}\" --file \"${FILE_PATH}\""
if [[ -n "$OWNER_OPEN_ID" ]]; then
  CMD="${CMD} --user ${OWNER_OPEN_ID}"
  echo "[feishu-doc-sync] 👤 Owner: ${OWNER_OPEN_ID}"
fi

# 执行
RESULT=$(eval "$CMD" 2>&1)
echo "$RESULT"

# 提取 URL
DOC_URL=$(echo "$RESULT" | grep -oP 'https://[^\s]+' | head -1)

if [[ -z "$DOC_URL" ]]; then
  echo "[feishu-doc-sync] ❌ 未能提取飞书文档 URL"
  exit 1
fi

echo "[feishu-doc-sync] 🔗 URL: ${DOC_URL}"

# 回填到 task-queue.json
python3 "${WALI_DIR}/scripts/update-feishu-url.py" "$TASK_ID" "$FIELD" "$DOC_URL"

echo "[feishu-doc-sync] ✅ 同步完成: ${TASK_ID}.${FIELD} = ${DOC_URL}"
