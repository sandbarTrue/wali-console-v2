#!/usr/bin/env python3
"""解析 proposal 中的 verify YAML 块"""
import re
import sys
import json

def unescape_yaml_string(s):
    """处理 YAML 字符串中的转义字符"""
    result = s
    # 去掉多余的反斜杠转义
    result = result.replace('\\"', '"')
    result = result.replace("\\'", "'")
    # 清理末尾可能残留的反斜杠
    if result.endswith('\\'):
        result = result[:-1]
    return result

def parse_verify_block(proposal_file):
    try:
        with open(proposal_file, 'r', encoding='utf-8') as f:
            content = f.read()
    except Exception as e:
        return {"error": str(e)}

    # 找到 verify: 块
    verify_pattern = r'^verify:\s*\n((?:  .+\n?)+)'
    match = re.search(verify_pattern, content, re.MULTILINE)

    if not match:
        verify_pattern2 = r'^verify:\s*\n((?:[ \t]+.+\n?)+)'
        match = re.search(verify_pattern2, content, re.MULTILINE)

    if not match:
        return {"error": "no verify block found"}

    verify_block = match.group(1)

    # 解析 YAML 块
    result = {"type": None, "checks": []}
    lines = verify_block.split('\n')
    current_check = None
    in_checks = False

    for line in lines:
        if not line.strip():
            continue
        stripped = line.lstrip()

        if stripped.startswith('type:'):
            result["type"] = stripped.split(':', 1)[1].strip().strip('"').strip("'")
            continue

        if stripped.startswith('checks:'):
            in_checks = True
            continue

        if in_checks and stripped.startswith('- name:'):
            if current_check:
                result["checks"].append(current_check)
            current_check = {"name": "", "run": "", "expect": None, "expect_gte": None, "expect_not": None, "expect_oneof": None}
            val = stripped.split(':', 1)[1].strip()
            current_check["name"] = unescape_yaml_string(val.strip('"').strip("'"))
            continue

        if current_check is not None:
            if stripped.startswith('run:'):
                val = stripped.split(':', 1)[1].strip()
                # 先去掉外层引号，再 unescape 内部转义
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                current_check["run"] = unescape_yaml_string(val)
            elif stripped.startswith('expect:'):
                val = stripped.split(':', 1)[1].strip()
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                current_check["expect"] = unescape_yaml_string(val)
            elif stripped.startswith('expect_gte:'):
                val = stripped.split(':', 1)[1].strip()
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                current_check["expect_gte"] = unescape_yaml_string(val)
            elif stripped.startswith('expect_not:'):
                val = stripped.split(':', 1)[1].strip()
                if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
                    val = val[1:-1]
                current_check["expect_not"] = unescape_yaml_string(val)
            elif stripped.startswith('expect_oneof:'):
                val = stripped.split(':', 1)[1].strip()
                if val.startswith('['):
                    try:
                        arr = json.loads(val)
                        current_check["expect_oneof"] = arr
                    except:
                        current_check["expect_oneof"] = [unescape_yaml_string(val.strip('"').strip("'"))]

    if current_check:
        result["checks"].append(current_check)

    return result

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "no file specified"}))
        sys.exit(1)
    
    result = parse_verify_block(sys.argv[1])
    print(json.dumps(result, ensure_ascii=False))
