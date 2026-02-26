#!/bin/bash
# pre-check.sh — 任务启动前流程合规检查
# 被 openspec-bg run.sh 调用，不通过则拒绝启动 Claude Code
#
# 用法: pre-check.sh <task_id> <project_path>
# 退出码: 0=通过, 1=不通过

TASK_ID="$1"
PROJECT="$2"
WORKSPACE="/root/.openclaw/workspace"
PROPOSALS_DIR="$WORKSPACE/proposals"
TASK_FILE="$WORKSPACE/TASK.md"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

ERRORS=0

echo "========================================="
echo "  流程合规检查 — $TASK_ID"
echo "========================================="

# 1. task_id 不能为空
if [ -z "$TASK_ID" ]; then
  echo -e "${RED}❌ task_id 为空，无法检查${NC}"
  exit 1
fi

# 2. 检查 proposal 文件存在
PROPOSAL_FILE="$PROPOSALS_DIR/${TASK_ID}.md"
if [ -f "$PROPOSAL_FILE" ]; then
  echo -e "${GREEN}✅ Proposal 文件存在: ${PROPOSAL_FILE}${NC}"
  
  # 3. 检查 proposal 包含必要段落
  if grep -q "## Intent\|## Scope\|## 问题分析" "$PROPOSAL_FILE"; then
    echo -e "${GREEN}✅ Proposal 包含 PRD 部分${NC}"
  else
    echo -e "${YELLOW}⚠️ Proposal 缺少 PRD 部分（Intent/Scope）${NC}"
  fi
  
  if grep -q "## Approach\|## 技术方案\|## Acceptance" "$PROPOSAL_FILE"; then
    echo -e "${GREEN}✅ Proposal 包含技术方案/验证方案${NC}"
  else
    echo -e "${RED}❌ Proposal 缺少技术方案或验证方案${NC}"
    ERRORS=$((ERRORS + 1))
  fi
  
  if grep -q "# Tasks\|## Tasks\|^- \[ \]" "$PROPOSAL_FILE"; then
    echo -e "${GREEN}✅ Proposal 包含任务清单${NC}"
  else
    echo -e "${YELLOW}⚠️ Proposal 缺少任务清单${NC}"
  fi

  # 4. 检查 proposal 包含 verify 块
  if grep -qE '^verify:\s*$|^verify:\s*\n\s+type:' "$PROPOSAL_FILE" 2>/dev/null; then
    echo -e "${GREEN}✅ Proposal 包含 verify 块${NC}"
  else
    echo -e "${RED}❌ Proposal 缺少 verify 块${NC}"
    echo -e "${YELLOW}   请在 proposal 文件末尾添加 verify 块，示例格式如下：${NC}"
    echo ""
    echo "verify:"
    echo "  type: script  # script | http | manual | browser"
    echo "  checks:"
    echo "    - name: \"检查名称\""
    echo "      run: \"shell命令\""
    echo "      expect: \"预期输出\""
    echo "    - name: \"另一个检查\""
    echo "      run: \"shell命令\""
    echo "      expect_gte: \"1\"  # 数字大于等于"
    echo ""
    ERRORS=$((ERRORS + 1))
  fi
else
  echo -e "${RED}❌ Proposal 文件不存在: ${PROPOSAL_FILE}${NC}"
  echo -e "${RED}   必须先创建提案才能启动 Claude Code${NC}"
  ERRORS=$((ERRORS + 1))
fi

# 5. 检查 TASK.md 中有该任务
if grep -q "id: $TASK_ID" "$TASK_FILE" 2>/dev/null; then
  echo -e "${GREEN}✅ TASK.md 中已注册${NC}"
else
  echo -e "${RED}❌ TASK.md 中未注册 task_id: $TASK_ID${NC}"
  ERRORS=$((ERRORS + 1))
fi

echo "========================================="
if [ $ERRORS -gt 0 ]; then
  echo -e "${RED}❌ 检查未通过（$ERRORS 个错误）— 拒绝启动${NC}"
  echo ""
  echo "修复方法:"
  echo "  1. 创建 proposals/${TASK_ID}.md（含 PRD + 技术方案 + verify 块）"
  echo "  2. 在 TASK.md 中注册任务"
  echo "  3. 重新启动"
  exit 1
else
  echo -e "${GREEN}✅ 全部通过 — 允许启动${NC}"
  exit 0
fi
