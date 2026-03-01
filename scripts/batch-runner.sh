#!/bin/bash
# batch-runner.sh — 批量编排器，按依赖关系串行/并行执行 TODO 列表
# 用法: bash scripts/batch-runner.sh --todos <todos.json> --project <dir> [--engine coco|claude-code] [--model-routing <config.json>] [--dry-run]

set -e

# 默认配置
DEFAULT_MODEL_ROUTING="$(dirname "$(readlink -f "$0")")/../config/agent-priority.json"
ENGINE="coco"
DRY_RUN=false
TIMESTAMP=$(date +%Y%m%d-%H%M%S)
BATCH_DIR="/tmp/batch-$TIMESTAMP"
PROGRESS_FILE="$BATCH_DIR/progress.json"
TASK_DONE_FILE="/tmp/task-done-batch-$TIMESTAMP.json"

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# 显示用法
usage() {
    cat <<EOF
批量编排器 — 按依赖关系串行/并行执行 TODO 列表

用法: $0 --todos <todos.json> --project <dir> [选项]

必选参数:
  --todos <file>         TODO 列表 JSON 文件
  --project <dir>        项目目录

可选参数:
  --engine <engine>      执行引擎: coco 或 claude-code (默认: coco)
  --model-routing <file> 模型路由配置文件 (默认: $DEFAULT_MODEL_ROUTING)
  --dry-run              只分析依赖关系，不实际执行
  -h, --help             显示此帮助信息

示例:
  $0 --todos todos.json --project /path/to/project
  $0 --todos todos.json --project /path/to/project --dry-run
  $0 --todos todos.json --project /path/to/project --engine claude-code --model-routing custom-routing.json

EOF
}

# 解析命令行参数
parse_args() {
    while [[ $# -gt 0 ]]; do
        case $1 in
            --todos)
                TODOS_FILE="$2"
                shift 2
                ;;
            --project)
                PROJECT_DIR="$2"
                shift 2
                ;;
            --engine)
                ENGINE="$2"
                shift 2
                ;;
            --model-routing)
                MODEL_ROUTING_FILE="$2"
                shift 2
                ;;
            --dry-run)
                DRY_RUN=true
                shift
                ;;
            -h|--help)
                usage
                exit 0
                ;;
            *)
                log_error "未知参数: $1"
                usage
                exit 1
                ;;
        esac
    done

    # 验证必选参数
    if [[ -z "$TODOS_FILE" ]]; then
        log_error "缺少 --todos 参数"
        usage
        exit 1
    fi
    if [[ -z "$PROJECT_DIR" ]]; then
        log_error "缺少 --project 参数"
        usage
        exit 1
    fi

    # 验证文件存在
    if [[ ! -f "$TODOS_FILE" ]]; then
        log_error "TODO 文件不存在: $TODOS_FILE"
        exit 1
    fi
    if [[ ! -d "$PROJECT_DIR" ]]; then
        log_error "项目目录不存在: $PROJECT_DIR"
        exit 1
    fi

    # 设置默认模型路由文件
    if [[ -z "$MODEL_ROUTING_FILE" ]]; then
        MODEL_ROUTING_FILE="$DEFAULT_MODEL_ROUTING"
    fi
    if [[ ! -f "$MODEL_ROUTING_FILE" ]]; then
        log_warn "模型路由文件不存在: $MODEL_ROUTING_FILE，将使用默认映射"
    fi

    # 验证引擎
    if [[ "$ENGINE" != "coco" && "$ENGINE" != "claude-code" ]]; then
        log_error "不支持的引擎: $ENGINE，只支持 coco 或 claude-code"
        exit 1
    fi
}

# 加载模型路由配置
load_model_routing() {
    if [[ -f "$MODEL_ROUTING_FILE" ]]; then
        log_info "加载模型路由配置: $MODEL_ROUTING_FILE"
        MODEL_ROUTING=$(cat "$MODEL_ROUTING_FILE")
        # 提取 rules 映射
        RULES=$(echo "$MODEL_ROUTING" | jq -r '.model_routing.rules[] | "\(.task_type):\(.model)"' 2>/dev/null || echo "")
    else
        log_warn "使用默认模型映射"
        # 默认映射
        declare -gA TASK_TYPE_TO_MODEL
        TASK_TYPE_TO_MODEL["feature"]="gpt-5.2"
        TASK_TYPE_TO_MODEL["bugfix"]="deepseek-v3.2"
        TASK_TYPE_TO_MODEL["test"]="deepseek-v3.2"
        TASK_TYPE_TO_MODEL["review"]="deepseek-v3.2"
        TASK_TYPE_TO_MODEL["architecture"]="gpt-5.2"
        TASK_TYPE_TO_MODEL["refactor"]="gpt-5.2"
        TASK_TYPE_TO_MODEL["ui_verify"]="gemini-3-pro"
        TASK_TYPE_TO_MODEL["frontend_visual"]="gemini-3-pro"
        TASK_TYPE_TO_MODEL["design_to_code"]="gemini-3-pro"
        return
    fi

    # 使用 jq 解析 JSON，构建映射
    declare -gA TASK_TYPE_TO_MODEL
    while IFS=: read -r task_type model; do
        TASK_TYPE_TO_MODEL["$task_type"]="$model"
        log_info "  映射: $task_type → $model"
    done <<< "$RULES"
}

# 获取任务类型对应的模型
get_model_for_task_type() {
    local task_type="$1"
    if [[ -v TASK_TYPE_TO_MODEL["$task_type"] ]]; then
        echo "${TASK_TYPE_TO_MODEL[$task_type]}"
    else
        # 默认模型
        echo "deepseek-v3.2"
    fi
}

# 分析依赖关系图
analyze_dependencies() {
    log_info "分析依赖关系图..."
    
    # 读取 todos
    TODOS_JSON=$(cat "$TODOS_FILE")
    TODOS=$(echo "$TODOS_JSON" | jq -c '.todos[]')
    
    # 构建数据结构
    declare -gA DEPENDENCIES
    declare -gA REVERSE_DEPS
    declare -ga TODO_IDS
    declare -gA TODO_MAP
    
    while IFS= read -r todo; do
        id=$(echo "$todo" | jq -r '.id')
        task=$(echo "$todo" | jq -r '.task')
        task_type=$(echo "$todo" | jq -r '.task_type')
        deps=$(echo "$todo" | jq -r '.deps[]?' 2>/dev/null || echo "")
        
        TODO_IDS+=("$id")
        TODO_MAP["$id"]="$todo"
        
        # 存储依赖
        DEPENDENCIES["$id"]="$deps"
        
        # 构建反向依赖
        for dep in $deps; do
            REVERSE_DEPS["$dep"]="${REVERSE_DEPS[$dep]} $id"
        done
        
        log_info "  TODO $id: $task ($task_type)"
        if [[ -n "$deps" ]]; then
            log_info "    依赖: $deps"
        fi
    done <<< "$TODOS"
    
    # 检查循环依赖
    detect_cycles
}

# 检测循环依赖
detect_cycles() {
    log_info "检查循环依赖..."
    
    # 简单DFS检测
    declare -A visited
    declare -A recursion_stack
    
    for id in "${TODO_IDS[@]}"; do
        if [[ -z "${visited[$id]}" ]]; then
            if dfs_cycle "$id"; then
                log_error "发现循环依赖"
                exit 1
            fi
        fi
    done
    
    log_success "无循环依赖"
}

dfs_cycle() {
    local node="$1"
    visited["$node"]=1
    recursion_stack["$node"]=1
    
    for dep in ${DEPENDENCIES["$node"]}; do
        if [[ -z "${visited[$dep]}" ]]; then
            if dfs_cycle "$dep"; then
                return 0
            fi
        elif [[ -n "${recursion_stack[$dep]}" ]]; then
            return 0
        fi
    done
    
    recursion_stack["$node"]=""
    return 1
}

# 拓扑排序，确定执行顺序
topological_sort() {
    log_info "拓扑排序..."
    
    declare -A in_degree
    declare -a queue=()
    declare -ga EXECUTION_ORDER=()
    
    # 计算入度
    for id in "${TODO_IDS[@]}"; do
        in_degree["$id"]=0
    done
    
    for id in "${TODO_IDS[@]}"; do
        for dep in ${DEPENDENCIES["$id"]}; do
            in_degree["$id"]=$((in_degree["$id"] + 1))
        done
    done
    
    # 入度为0的节点入队
    for id in "${TODO_IDS[@]}"; do
        if [[ ${in_degree["$id"]} -eq 0 ]]; then
            queue+=("$id")
        fi
    done
    
    # 处理队列
    while [[ ${#queue[@]} -gt 0 ]]; do
        # 取队首
        current="${queue[0]}"
        queue=("${queue[@]:1}")
        EXECUTION_ORDER+=("$current")
        
        # 更新后继节点的入度
        for successor in ${REVERSE_DEPS["$current"]}; do
            in_degree["$successor"]=$((in_degree["$successor"] - 1))
            if [[ ${in_degree["$successor"]} -eq 0 ]]; then
                queue+=("$successor")
            fi
        done
    done
    
    # 检查是否所有节点都被处理
    if [[ ${#EXECUTION_ORDER[@]} -ne ${#TODO_IDS[@]} ]]; then
        log_error "依赖图中存在环或无法解析的依赖"
        exit 1
    fi
    
    log_success "拓扑排序完成"
    log_info "执行顺序: ${EXECUTION_ORDER[*]}"
}

# 准备执行环境
prepare_environment() {
    log_info "准备执行环境..."
    
    # 创建批次目录
    mkdir -p "$BATCH_DIR"
    log_info "批次目录: $BATCH_DIR"
    
    # 初始化进度文件
    cat > "$PROGRESS_FILE" <<EOF
{
  "total": ${#TODO_IDS[@]},
  "completed": 0,
  "running": 0,
  "pending": ${#TODO_IDS[@]},
  "todos": {}
}
EOF
    
    # 复制 todos 文件到批次目录
    cp "$TODOS_FILE" "$BATCH_DIR/todos.json"
    
    log_success "环境准备完成"
}

# 显示 dry-run 结果
show_dry_run() {
    log_info "===== DRY RUN 结果 ====="
    log_info "批次目录: $BATCH_DIR"
    log_info "执行引擎: $ENGINE"
    log_info "项目目录: $PROJECT_DIR"
    log_info ""
    log_info "TODO 列表 (${#TODO_IDS[@]} 个):"
    
    for id in "${EXECUTION_ORDER[@]}"; do
        todo="${TODO_MAP[$id]}"
        task=$(echo "$todo" | jq -r '.task')
        task_type=$(echo "$todo" | jq -r '.task_type')
        deps=$(echo "$todo" | jq -r '.deps[]?' 2>/dev/null | tr '\n' ' ' | sed 's/ $//')
        model=$(get_model_for_task_type "$task_type")
        
        log_info "  [$id] $task"
        log_info "      类型: $task_type → 模型: $model"
        if [[ -n "$deps" ]]; then
            log_info "      依赖: $deps"
        fi
    done
    
    log_info ""
    log_info "并行执行组:"
    
    # 找出可以并行执行的组（同一层的节点）
    declare -A level_map
    declare -i max_level=0
    
    for id in "${EXECUTION_ORDER[@]}"; do
        # 计算节点的深度（最长依赖路径）
        level=0
        for dep in ${DEPENDENCIES["$id"]}; do
            dep_level=${level_map["$dep"]:-0}
            if [[ $dep_level -ge $level ]]; then
                level=$((dep_level + 1))
            fi
        done
        level_map["$id"]=$level
        if [[ $level -gt $max_level ]]; then
            max_level=$level
        fi
    done
    
    # 按层级分组
    for ((level=0; level<=max_level; level++)); do
        group=()
        for id in "${EXECUTION_ORDER[@]}"; do
            if [[ ${level_map["$id"]} -eq $level ]]; then
                group+=("$id")
            fi
        done
        if [[ ${#group[@]} -gt 0 ]]; then
            log_info "  层级 $level (可并行): ${group[*]}"
        fi
    done
    
    log_info "========================="
}

# 执行单个 TODO
execute_todo() {
    local id="$1"
    local todo="${TODO_MAP[$id]}"
    local task=$(echo "$todo" | jq -r '.task')
    local task_type=$(echo "$todo" | jq -r '.task_type')
    local model=$(get_model_for_task_type "$task_type")
    
    log_info "执行 TODO $id: $task"
    log_info "  模型: $model"
    
    # 准备日志文件
    local log_file="$BATCH_DIR/todo-$id.log"
    local done_file="$BATCH_DIR/todo-$id.done"
    
    # 构建命令
    local cmd=""
    if [[ "$ENGINE" == "coco" ]]; then
        # 添加超时防止任务卡住
        cmd="timeout 300s coco -c \"model.name=$model\" --yolo -p \"$task\""
    elif [[ "$ENGINE" == "claude-code" ]]; then
        # 注意: claude-code 可能需要不同的参数格式
        cmd="timeout 300s claude-code --model \"$model\" --prompt \"$task\""
    else
        log_error "未知引擎: $ENGINE"
        return 1
    fi
    
    # 完整的屏幕会话命令
    local screen_cmd="cd \"$PROJECT_DIR\" && $cmd > \"$log_file\" 2>&1; echo \$? > \"$done_file\""
    local session_name="batch-$TIMESTAMP-$id"
    
    log_info "  启动 screen 会话: $session_name"
    log_info "  日志文件: $log_file"
    
    # 启动 screen 会话
    screen -dmS "$session_name" bash -c "$screen_cmd"
    
    # 记录会话信息
    echo "$session_name" > "$BATCH_DIR/todo-$id.session"
    
    # 在后台启动等待进程
    (wait_for_todo "$id" &)
    
    log_success "TODO $id 已启动"
}

# 等待 TODO 完成
wait_for_todo() {
    local id="$1"
    local done_file="$BATCH_DIR/todo-$id.done"
    local session_file="$BATCH_DIR/todo-$id.session"
    local session_name=""
    
    if [[ -f "$session_file" ]]; then
        session_name=$(cat "$session_file")
    fi
    
    log_info "等待 TODO $id 完成..."
    
    # 轮询检查完成文件
    while [[ ! -f "$done_file" ]]; do
        # 检查 screen 会话是否还在运行
        if [[ -n "$session_name" ]]; then
            if ! screen -list | grep -Fq "$session_name"; then
                log_warn "screen 会话 $session_name 已结束，但未找到完成标记"
                # 创建完成标记，假设失败
                echo "1" > "$done_file"
                break
            fi
        fi
        sleep 5
    done
    
    # 读取退出码
    local exit_code=$(cat "$done_file" 2>/dev/null || echo "1")
    
    # 更新进度
    update_progress "$id" "$exit_code"
    
    if [[ "$exit_code" == "0" ]]; then
        log_success "TODO $id 完成 (成功)"
    else
        log_warn "TODO $id 完成 (失败，退出码: $exit_code)"
    fi
}

# 更新进度文件
update_progress() {
    local id="$1"
    local exit_code="$2"
    
    # 读取当前进度
    local progress=$(cat "$PROGRESS_FILE")
    
    # 使用 jq 更新
    local new_progress=$(echo "$progress" | jq \
        --arg id "$id" \
        --argjson exit_code "$exit_code" \
        '.todos[$id] = {"status": "completed", "exit_code": $exit_code} |
         .completed = (.todos | map(select(.status == "completed")) | length) |
         .running = (.todos | map(select(.status == "running")) | length) |
         .pending = .total - .completed - .running')
    
    echo "$new_progress" > "$PROGRESS_FILE"
}

# 启动待执行的 TODO
start_pending_todos() {
    log_info "启动待执行的 TODO..."
    
    # 找出所有未开始的 TODO
    for id in "${EXECUTION_ORDER[@]}"; do
        local todo="${TODO_MAP[$id]}"
        local deps=${DEPENDENCIES["$id"]}
        
        # 检查依赖是否都已完成
        local deps_completed=true
        for dep in $deps; do
            # 检查进度文件中该依赖的状态
            local dep_status=$(jq -r ".todos[\"$dep\"].status // \"pending\"" "$PROGRESS_FILE" 2>/dev/null || echo "pending")
            if [[ "$dep_status" != "completed" ]]; then
                deps_completed=false
                break
            fi
        done
        
        # 检查是否已启动或完成
        local current_status=$(jq -r ".todos[\"$id\"].status // \"pending\"" "$PROGRESS_FILE" 2>/dev/null || echo "pending")
        
        if [[ "$current_status" == "pending" && "$deps_completed" == true ]]; then
            # 标记为运行中
            local progress=$(cat "$PROGRESS_FILE")
            local new_progress=$(echo "$progress" | jq \
                --arg id "$id" \
                '.todos[$id] = {"status": "running"} |
                 .running = (.todos | map(select(.status == "running")) | length) |
                 .pending = .total - .completed - .running')
            echo "$new_progress" > "$PROGRESS_FILE"
            
            # 执行 TODO
            execute_todo "$id"
        fi
    done
}

# 监控进度
monitor_progress() {
    log_info "开始监控进度..."
    
    local all_completed=false
    
    while [[ "$all_completed" == false ]]; do
        # 读取当前进度
        local progress=$(cat "$PROGRESS_FILE")
        local completed=$(echo "$progress" | jq -r '.completed')
        local total=$(echo "$progress" | jq -r '.total')
        
        log_info "进度: $completed/$total 完成"
        
        if [[ "$completed" -eq "$total" ]]; then
            all_completed=true
            break
        fi
        
        # 启动可以开始的 TODO
        start_pending_todos
        
        # 等待一段时间再检查
        sleep 10
    done
    
    log_success "所有 TODO 已完成"
}

# 完成回调
completion_callback() {
    log_info "执行完成回调..."
    
    # 创建完成文件
    cat > "$TASK_DONE_FILE" <<EOF
{
  "batch_id": "$TIMESTAMP",
  "completed_at": "$(date -Iseconds)",
  "total_todos": ${#TODO_IDS[@]},
  "successful": $(jq '[.todos[] | select(.exit_code == 0)] | length' "$PROGRESS_FILE"),
  "failed": $(jq '[.todos[] | select(.exit_code != 0)] | length' "$PROGRESS_FILE"),
  "progress_file": "$PROGRESS_FILE",
  "batch_dir": "$BATCH_DIR"
}
EOF
    
    log_success "完成文件已创建: $TASK_DONE_FILE"
    
    # 尝试发送事件到 Event Bus
    if curl -s http://localhost:3850/health > /dev/null 2>&1; then
        log_info "发送事件到 Event Bus..."
        curl -s -X POST http://localhost:3850/event \
            -H "Content-Type: application/json" \
            -d "{
                \"type\": \"task.completed\",
                \"batch_id\": \"$TIMESTAMP\",
                \"total\": ${#TODO_IDS[@]},
                \"successful\": $(jq '[.todos[] | select(.exit_code == 0)] | length' "$PROGRESS_FILE"),
                \"failed\": $(jq '[.todos[] | select(.exit_code != 0)] | length' "$PROGRESS_FILE")
            }" || log_warn "无法发送事件到 Event Bus"
    else
        log_warn "Event Bus 不可用，跳过事件发送"
    fi
    
    log_success "完成回调执行完毕"
}

# 主函数
main() {
    log_info "批量编排器启动"
    
    # 解析参数
    parse_args "$@"
    
    # 加载模型路由
    load_model_routing
    
    # 分析依赖
    analyze_dependencies
    
    # 拓扑排序
    topological_sort
    
    # 准备环境
    prepare_environment
    
    # 如果是 dry-run 模式
    if [[ "$DRY_RUN" == true ]]; then
        show_dry_run
        log_success "Dry run 完成，未实际执行"
        exit 0
    fi
    
    # 实际执行
    log_info "开始实际执行..."
    
    # 监控进度
    monitor_progress
    
    # 完成回调
    completion_callback
    
    log_success "批量编排器执行完成"
    log_info "批次目录: $BATCH_DIR"
    log_info "完成文件: $TASK_DONE_FILE"
}

# 运行主函数
main "$@"