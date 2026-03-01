#!/bin/bash
#
# Policy Gate - 安全策略门禁脚本
# Usage: bash scripts/policy-check.sh <command-or-description>
#

set -euo pipefail

# 配置
POLICY_FILE="${POLICY_FILE:-config/policy-rules.json}"
NOTIFY_SCRIPT="${NOTIFY_SCRIPT:-scripts/notify.sh}"

# 检查参数
if [ $# -lt 1 ]; then
    echo "Usage: $0 <command-or-description>" >&2
    exit 1
fi

INPUT="$1"

# 检查策略文件是否存在
if [ ! -f "$POLICY_FILE" ]; then
    echo "Error: Policy file not found: $POLICY_FILE" >&2
    # 没有策略文件时默认允许
    echo "ALLOWED"
    exit 0
fi

# 读取并解析策略规则
# 使用 jq 如果可用，否则使用 grep/awk 简单解析
has_jq=false
if command -v jq &>/dev/null; then
    has_jq=true
fi

# 发送通知函数
send_notification() {
    local rule_id="$1"
    local severity="$2"
    local input="$3"

    if [ -f "$NOTIFY_SCRIPT" ] && [ -x "$NOTIFY_SCRIPT" ]; then
        local message="🚨 P0 安全告警\n规则: $rule_id\n严重级别: $severity\n操作: $input"
        # 调用通知脚本，忽略错误
        bash "$NOTIFY_SCRIPT" "$message" 2>/dev/null || true
    fi
}

# 匹配规则的主逻辑
match_rules() {
    local input="$1"
    local result="ALLOWED"

    if [ "$has_jq" = true ]; then
        # 使用 jq 解析 JSON
        local rules_count
        rules_count=$(jq '.rules | length' "$POLICY_FILE")

        for ((i=0; i<rules_count; i++)); do
            local id pattern severity action
            id=$(jq -r ".rules[$i].id" "$POLICY_FILE")
            pattern=$(jq -r ".rules[$i].pattern" "$POLICY_FILE")
            severity=$(jq -r ".rules[$i].severity" "$POLICY_FILE")
            action=$(jq -r ".rules[$i].action" "$POLICY_FILE")

            # 使用 grep 进行正则匹配（ERE 模式）
            if echo "$input" | grep -qE "$pattern" 2>/dev/null; then
                if [ "$action" = "block" ]; then
                    result="BLOCKED|$id|$severity"
                    # 发送 P0 告警通知
                    if [ "$severity" = "P0" ]; then
                        send_notification "$id" "$severity" "$input"
                    fi
                    echo "$result"
                    return 0
                elif [ "$action" = "require_approval" ]; then
                    result="REQUIRE_APPROVAL|$id|$severity"
                    echo "$result"
                    return 0
                fi
            fi
        done
    else
        # 没有 jq，使用简单的 grep 方法从 JSON 中提取规则
        # 这是一个简化版本，假设 JSON 格式相对标准
        local temp_rules
        temp_rules=$(grep -o '"id"[^}]*' "$POLICY_FILE" 2>/dev/null || true)

        if [ -n "$temp_rules" ]; then
            # 提取所有规则并使用基本匹配
            while IFS= read -r rule; do
                local id pattern severity action
                id=$(echo "$rule" | grep -o '"id"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')
                pattern=$(echo "$rule" | grep -o '"pattern"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"pattern"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')
                severity=$(echo "$rule" | grep -o '"severity"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"severity"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')
                action=$(echo "$rule" | grep -o '"action"[[:space:]]*:[[:space:]]*"[^"]*"' | sed 's/.*"action"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')

                if [ -n "$pattern" ] && echo "$input" | grep -qE "$pattern" 2>/dev/null; then
                    if [ "$action" = "block" ]; then
                        result="BLOCKED|$id|$severity"
                        if [ "$severity" = "P0" ]; then
                            send_notification "$id" "$severity" "$input"
                        fi
                        echo "$result"
                        return 0
                    elif [ "$action" = "require_approval" ]; then
                        result="REQUIRE_APPROVAL|$id|$severity"
                        echo "$result"
                        return 0
                    fi
                fi
            done <<< "$temp_rules"
        fi
    fi

    echo "$result"
    return 0
}

# 主逻辑
main() {
    local result
    result=$(match_rules "$INPUT")
    echo "$result"

    # 根据结果设置退出码
    case "${result%%|*}" in
        "BLOCKED")
            exit 1
            ;;
        "REQUIRE_APPROVAL")
            exit 2
            ;;
        "ALLOWED")
            exit 0
            ;;
        *)
            exit 0
            ;;
    esac
}

# 运行主函数
main "$@"
