#!/usr/bin/env bash
# scripts/test-generator.sh
#
# 用法:
#   bash scripts/test-generator.sh <source-file-or-dir> [--output <test-file>]
#
# 说明:
# - 支持 JavaScript/TypeScript (.js/.ts/.tsx) 与 Shell (.sh)
# - 该脚本是 wrapper：实际测试生成由 coco 完成

set -euo pipefail

usage() {
  cat <<'EOF'
用法:
  bash scripts/test-generator.sh <source-file-or-dir> [--output <test-file>]

参数:
  <source-file-or-dir>  目标源码文件或目录
  --output <test-file>  指定输出测试文件路径（source 为目录时生成单个聚合测试文件）

环境变量:
  MODEL  coco 使用的模型名（默认: gpt-5.2）
EOF
}

die() {
  echo "❌ $*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "缺少依赖命令：$1"
}

strip_markdown_fences_to_file() {
  # 将 coco 可能输出的 markdown code fence 变成纯代码
  # - 如果存在 ```...```，优先提取第一段 fenced code
  # - 否则仅删除以 ``` 开头的行
  local in="$1"
  local out="$2"
  if awk '
    BEGIN{inside=0; printed=0}
    /^```/ {
      if(inside==0){inside=1; next}
      else {inside=0; exit}
    }
    { if(inside==1){print; printed=1} }
    END{ if(printed==0) exit 2 }
  ' "$in" >"$out" 2>/dev/null; then
    return 0
  fi

  # fallback: remove fence markers only
  sed '/^```/d' "$in" >"$out"
}

detect_language() {
  local src="$1"
  case "$src" in
    *.js) echo "javascript" ;;
    *.ts|*.tsx) echo "typescript" ;;
    *.sh) echo "shell" ;;
    *) echo "unknown" ;;
  esac
}

default_output_for_source() {
  local src="$1"
  local dir base name ext
  dir="$(dirname "$src")"
  base="$(basename "$src")"
  name="${base%.*}"
  ext="${base##*.}"

  case "$ext" in
    js) echo "$dir/${name}_test.js" ;;
    ts|tsx) echo "$dir/${name}.test.ts" ;;
    # Shell 源文件也输出 Jest/Vitest 风格测试（Node.js 运行），保持与验收一致
    sh) echo "$dir/${name}_test.js" ;;
    *) return 1 ;;
  esac
}

default_output_for_dir() {
  local dir="$1"
  # 目录默认输出：如果存在 ts/tsx，则输出 ts；否则输出 js
  if find "$dir" -type f \( -name '*.ts' -o -name '*.tsx' \) \
      ! -path '*/node_modules/*' ! -path '*/.next/*' ! -path '*/dist/*' ! -path '*/build/*' ! -path '*/out/*' ! -path '*/coverage/*' \
      -print -quit 2>/dev/null | grep -q .; then
    echo "$dir/generated.test.ts"
  else
    echo "$dir/generated_test.js"
  fi
}

extract_exports_js_ts() {
  local src="$1"
  {
    # export function foo
    grep -Eo '^[[:space:]]*export[[:space:]]+(async[[:space:]]+)?function[[:space:]]+[A-Za-z_][A-Za-z0-9_]*' "$src" 2>/dev/null \
      | awk '{print $NF}'

    # export const foo
    grep -Eo '^[[:space:]]*export[[:space:]]+(const|let|var)[[:space:]]+[A-Za-z_][A-Za-z0-9_]*' "$src" 2>/dev/null \
      | awk '{print $3}'

    # exports.foo =
    grep -Eo 'exports\.[A-Za-z_][A-Za-z0-9_]*' "$src" 2>/dev/null \
      | sed 's/^exports\.//'
  } | sed '/^$/d' | sort -u | paste -sd', ' -
}

extract_exports_sh() {
  local src="$1"
  {
    grep -Eo '^[[:space:]]*function[[:space:]]+[A-Za-z_][A-Za-z0-9_]*' "$src" 2>/dev/null \
      | awk '{print $2}'
    grep -Eo '^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*[[:space:]]*\(\)[[:space:]]*\{' "$src" 2>/dev/null \
      | sed -E 's/^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*\(\)[[:space:]]*\{.*/\1/'
  } | sed '/^$/d' | sort -u | paste -sd', ' -
}

make_prompt() {
  local src="$1"
  local lang="$2"
  local exports="$3"
  local out_basename="$4"
  local import_hint="$5"
  local subject_path="$6"

 cat <<EOF
为以下代码生成测试：

你是资深测试工程师。请为下面的源码生成可执行的单元测试文件，要求：

1) 必须覆盖每个导出函数/handler 的三类用例：
   - happy path：正常输入 → 正常输出
   - boundary：空值、极值、类型错误/缺失字段等边界
   - error：异常抛出、错误码/错误对象等
2) 先给出“测试用例清单”（用注释写在文件顶部即可），然后输出完整测试代码。
3) 输出必须是“纯代码文件”，不要包含解释文字、不要 markdown 代码块围栏（不要输出三反引号）。
4) 测试格式使用 Jest/Vitest 兼容的 API（describe/it/test/expect）。
5) 尽量不要依赖真实网络/文件系统；需要时用 mock。

语言: $lang
目标测试文件名: $out_basename
已识别导出符号(可能不完整): ${exports:-（未识别到，按源码自行判断）}

被测模块路径（以测试文件所在目录为基准，可直接用于 require/import）: $subject_path

关于导入/执行：
$import_hint

源码如下：
$(cat "$src")
EOF
}

make_prompt_multi() {
  local lang_summary="$1"
  local exports_summary="$2"
  local out_basename="$3"
  local import_hint="$4"
  local sources_blob_file="$5"

  cat <<EOF
为以下代码生成测试：

你是资深测试工程师。请为下面“多个源码文件”生成一个可执行的单元测试文件，要求：

1) 对每个文件的导出函数/handler 都必须覆盖三类用例：
   - happy path：正常输入 → 正常输出
   - boundary：空值、极值、类型错误/缺失字段等边界
   - error：异常抛出、错误码/错误对象等
2) 先给出“测试用例清单”（用注释写在文件顶部即可），然后输出完整测试代码。
3) 输出必须是“纯代码文件”，不要包含解释文字、不要 markdown 代码块围栏（不要输出三反引号）。
4) 测试格式使用 Jest/Vitest 兼容的 API（describe/it/test/expect）。
5) 尽量不要依赖真实网络/文件系统；需要时用 mock。

目标测试文件名: $out_basename
语言概览: $lang_summary
已识别导出符号概览(可能不完整):
$exports_summary

关于导入/执行：
$import_hint

源码如下（包含“建议导入路径”提示；以测试文件所在目录为基准）：
$(cat "$sources_blob_file")
EOF
}

generate_one() {
  local src="$1"
  local out="$2"

  [[ -f "$src" ]] || die "源文件不存在：$src"

  local lang exports import_hint out_base tmp_raw tmp_clean
  lang="$(detect_language "$src")"
  [[ "$lang" != "unknown" ]] || die "不支持的文件类型：$src"

  out_base="$(basename "$out")"
  mkdir -p "$(dirname "$out")"

  case "$lang" in
    javascript|typescript)
      exports="$(extract_exports_js_ts "$src" || true)"
      ;;
    shell)
      exports="$(extract_exports_sh "$src" || true)"
      ;;
  esac

  # 根据输出后缀，给出更严格的导入提示，降低 node --check 失败概率
  case "$out" in
    *.js)
      import_hint=$(cat <<'EOF'
- 目标是生成 .js 测试文件：请使用 CommonJS（require/module.exports）写法导入被测模块，避免 ESM import。
- 请使用上方给出的“被测模块路径”进行 require，不要把源码全文内联进测试文件。
- 不要输出任何 TypeScript 语法（类型标注、interface、as const 等）。
- 需要 mock 时优先使用 jest.mock（或 vitest 的 vi.mock，但保持 Jest 兼容）。
EOF
)
      ;;
    *.ts)
      import_hint=$(cat <<'EOF'
- 目标是生成 .ts 测试文件：可以使用 ESM import 语法导入被测模块。
- 请使用上方给出的“被测模块路径”进行 import，不要把源码全文内联进测试文件。
- 避免依赖 Next.js 运行时；如为 Next route handler，尽量 mock request/response。
EOF
)
      ;;
    *)
      import_hint=$(cat <<'EOF'
- 输出需符合目标文件语言与后缀。
EOF
)
      ;;
  esac

  tmp_raw="$(mktemp)"
  tmp_clean="$(mktemp)"

  # shellcheck disable=SC2153
  local prompt
  # 给 coco 一个稳定的导入路径提示，避免它“猜路径”或把源码内联进测试里
  local out_dir src_abs rel subject_path
  out_dir="$(dirname "$out")"
  if command -v realpath >/dev/null 2>&1; then
    src_abs="$(realpath "$src")"
    rel="$(realpath --relative-to="$out_dir" "$src_abs" 2>/dev/null || echo "$src_abs")"
  else
    rel="$src"
  fi
  if [[ "$rel" = /* ]]; then
    subject_path="$rel"
  elif [[ "$rel" == ./* || "$rel" == ../* ]]; then
    subject_path="$rel"
  else
    subject_path="./$rel"
  fi

  prompt="$(make_prompt "$src" "$lang" "$exports" "$out_base" "$import_hint" "$subject_path")"

  # 调用 coco 生成测试
  coco -c "model.name=${MODEL:-gpt-5.2}" --yolo -p "$prompt" >"$tmp_raw"

  strip_markdown_fences_to_file "$tmp_raw" "$tmp_clean"
  mv "$tmp_clean" "$out"
  rm -f "$tmp_raw" || true

  # 基础语法校验（仅对 JS 做 node --check）
  if [[ "$out" == *.js ]]; then
    if command -v node >/dev/null 2>&1; then
      if ! node --check "$out" >/dev/null 2>&1; then
        die "生成的 JS 测试语法校验失败（node --check）：$out"
      fi
    fi
  fi

  echo "✅ 已生成：$out"
}

generate_dir_aggregate() {
  local source_dir="$1"
  local out="$2"

  [[ -d "$source_dir" ]] || die "目录不存在：$source_dir"

  local files
  mapfile -t files < <(
    find "$source_dir" -type f \( -name '*.js' -o -name '*.ts' -o -name '*.tsx' -o -name '*.sh' \) \
      ! -path '*/node_modules/*' \
      ! -path '*/.next/*' \
      ! -path '*/dist/*' \
      ! -path '*/build/*' \
      ! -path '*/out/*' \
      ! -path '*/coverage/*' \
      ! -name '*_test.js' \
      ! -name '*.test.ts' \
      | sort
  )

  if [[ ${#files[@]} -eq 0 ]]; then
    die "目录中未找到可处理的文件（.js/.ts/.tsx/.sh）：$source_dir"
  fi

  mkdir -p "$(dirname "$out")"

  local tmp_sources tmp_raw tmp_clean
  tmp_sources="$(mktemp)"
  tmp_raw="$(mktemp)"
  tmp_clean="$(mktemp)"

  local out_dir out_base
  out_dir="$(dirname "$out")"
  out_base="$(basename "$out")"

  local lang_summary="" exports_summary=""
  : >"$tmp_sources"

  local f lang exports rel subject_path
  for f in "${files[@]}"; do
    lang="$(detect_language "$f")"
    case "$lang" in
      javascript|typescript) exports="$(extract_exports_js_ts "$f" || true)" ;;
      shell) exports="$(extract_exports_sh "$f" || true)" ;;
      *) exports="" ;;
    esac

    if command -v realpath >/dev/null 2>&1; then
      rel="$(realpath --relative-to="$out_dir" "$(realpath "$f")" 2>/dev/null || echo "$f")"
    else
      rel="$f"
    fi

    if [[ "$rel" = /* ]]; then
      subject_path="$rel"
    elif [[ "$rel" == ./* || "$rel" == ../* ]]; then
      subject_path="$rel"
    else
      subject_path="./$rel"
    fi

    if [[ -z "$lang_summary" ]]; then
      lang_summary="$lang"
    else
      lang_summary="$lang_summary, $lang"
    fi

    exports_summary+="- $f ($lang): ${exports:-（未识别到）}\n"

    {
      echo "\n/* ===== FILE: $f ===== */"
      echo "/* 建议导入路径: $subject_path */"
      echo "/* 识别到的导出: ${exports:-（未识别到）} */"
      cat "$f"
      echo "\n/* ===== END FILE: $f ===== */\n"
    } >>"$tmp_sources"
  done

  local import_hint
  case "$out" in
    *.js)
      import_hint=$(cat <<'EOF'
- 目标是生成 .js 测试文件：请使用 CommonJS（require/module.exports）写法导入各被测模块。
- 对每个源码文件：优先用其“建议导入路径”进行 require，不要把源码全文内联进测试文件。
- 不要输出任何 TypeScript 语法（类型标注、interface、as const 等）。
EOF
)
      ;;
    *.ts)
      import_hint=$(cat <<'EOF'
- 目标是生成 .ts 测试文件：可以使用 ESM import 语法或 require（保持 Jest/Vitest 兼容）。
- 对每个源码文件：优先用其“建议导入路径”进行 import/require，不要把源码全文内联进测试文件。
EOF
)
      ;;
    *)
      import_hint="- 输出需符合目标文件语言与后缀。" ;;
  esac

  local prompt
  prompt="$(make_prompt_multi "$lang_summary" "$exports_summary" "$out_base" "$import_hint" "$tmp_sources")"

  coco -c "model.name=${MODEL:-gpt-5.2}" --yolo -p "$prompt" >"$tmp_raw"
  strip_markdown_fences_to_file "$tmp_raw" "$tmp_clean"
  mv "$tmp_clean" "$out"

  rm -f "$tmp_sources" "$tmp_raw" || true

  if [[ "$out" == *.js ]]; then
    if command -v node >/dev/null 2>&1; then
      if ! node --check "$out" >/dev/null 2>&1; then
        die "生成的 JS 测试语法校验失败（node --check）：$out"
      fi
    fi
  fi

  echo "✅ 已生成：$out"
}

main() {
  local source=""
  local output=""

  if [[ $# -lt 1 ]]; then
    usage
    exit 1
  fi

  while [[ $# -gt 0 ]]; do
    case "$1" in
      -h|--help)
        usage
        exit 0
        ;;
      --output)
        [[ $# -ge 2 ]] || die "--output 需要一个参数"
        output="$2"
        shift 2
        ;;
      --)
        shift
        break
        ;;
      -* )
        die "未知参数：$1"
        ;;
      *)
        if [[ -z "$source" ]]; then
          source="$1"
          shift
        else
          die "多余参数：$1"
        fi
        ;;
    esac
  done

  [[ -n "$source" ]] || die "缺少 <source-file-or-dir>"
  [[ -e "$source" ]] || die "路径不存在：$source"

  if ! command -v coco >/dev/null 2>&1; then
    die "coco 不可用：请先安装/配置 coco，或将其加入 PATH"
  fi
  # node 仅用于对 .js 输出做语法校验
  if command -v node >/dev/null 2>&1; then
    :
  else
    echo "⚠️  未检测到 node：将跳过 node --check 语法校验" >&2
  fi

  if [[ -d "$source" ]]; then
    local out
    if [[ -n "$output" ]]; then
      out="$output"
    else
      out="$(default_output_for_dir "$source")" || die "无法推导默认输出文件名：$source"
    fi
    generate_dir_aggregate "$source" "$out"
  else
    local out
    if [[ -n "$output" ]]; then
      out="$output"
    else
      out="$(default_output_for_source "$source")" || die "无法推导默认输出文件名：$source"
    fi
    generate_one "$source" "$out"
  fi
}

main "$@"
