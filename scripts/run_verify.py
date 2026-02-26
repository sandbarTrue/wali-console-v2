#!/usr/bin/env python3
"""执行 verify 检查"""
import subprocess
import json
import sys
import os

def run_command(cmd, cwd, timeout=30):
    """执行 shell 命令，返回输出"""
    try:
        result = subprocess.run(
            cmd,
            shell=True,
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=cwd
        )
        return result.stdout.strip(), result.returncode
    except subprocess.TimeoutExpired:
        return "TIMEOUT", -1
    except Exception as e:
        return str(e), -1

def check_http(url, expected_code, cwd, timeout=10):
    """检查 HTTP 状态码"""
    cmd = f"curl -s -o /dev/null -w '%{{http_code}}' --max-time {timeout} '{url}'"
    output, code = run_command(cmd, cwd, timeout)
    return output.strip(), output.strip() == str(expected_code)

def run_script_check(check, cwd):
    """执行 script 类型检查"""
    name = check.get("name", "unnamed")
    cmd = check.get("run", "")

    if not cmd:
        return {"name": name, "status": "FAIL", "detail": "no run command", "actual": ""}, False

    output, returncode = run_command(cmd, cwd)

    expect = check.get("expect")
    expect_gte = check.get("expect_gte")
    expect_not = check.get("expect_not")
    expect_oneof = check.get("expect_oneof")

    passed_check = False
    detail = ""

    if expect is not None:
        passed_check = output == expect
        detail = f"expected '{expect}', got '{output}'"
    elif expect_gte is not None:
        try:
            val = float(output)
            target = float(expect_gte)
            passed_check = val >= target
            detail = f"expected >= {target}, got {val}"
        except ValueError:
            passed_check = False
            detail = f"expected number >= {expect_gte}, got non-number '{output}'"
    elif expect_not is not None:
        passed_check = output != expect_not
        detail = f"expected not '{expect_not}', got '{output}'"
    elif expect_oneof is not None:
        passed_check = output in expect_oneof
        detail = f"expected one of {expect_oneof}, got '{output}'"
    else:
        passed_check = returncode == 0
        detail = f"exit code {returncode}, output: {output}"

    if passed_check:
        print(f"  ✅ {name}")
        return {"name": name, "status": "PASS", "detail": "", "actual": output}, True
    else:
        print(f"  ❌ {name}: {detail}")
        return {"name": name, "status": "FAIL", "detail": detail, "actual": output}, False

def run_http_check(check, cwd):
    """执行 http 类型检查"""
    name = check.get("name", "unnamed")
    url = check.get("run", "")
    expected_code = check.get("expect", 200)

    if not url:
        return {"name": name, "status": "FAIL", "detail": "no URL", "actual": ""}, False

    output, is_pass = check_http(url, expected_code, cwd)

    if is_pass:
        print(f"  ✅ {name} (HTTP {expected_code})")
        return {"name": name, "status": "PASS", "detail": "", "actual": output}, True
    else:
        print(f"  ❌ {name}: expected {expected_code}, got {output}")
        return {"name": name, "status": "FAIL", "detail": f"HTTP {output}", "actual": output}, False

def main():
    if len(sys.argv) < 5:
        print("Usage: run_verify.py <verify_json> <verify_type> <workspace> <result_file>")
        sys.exit(1)

    verify_data = json.loads(sys.argv[1])
    verify_type = sys.argv[2]
    workspace = sys.argv[3]
    result_file = sys.argv[4]

    os.chdir(workspace)

    checks = verify_data.get("checks", [])
    results = []
    total = 0
    passed = 0
    failed = 0
    needs_manual = False
    needs_browser = False

    if verify_type == "script":
        for check in checks:
            result, is_pass = run_script_check(check, workspace)
            results.append(result)
            total += 1
            if is_pass:
                passed += 1
            else:
                failed += 1
    elif verify_type == "http":
        for check in checks:
            result, is_pass = run_http_check(check, workspace)
            results.append(result)
            total += 1
            if is_pass:
                passed += 1
            else:
                failed += 1
    elif verify_type == "manual":
        print("  ⏳ Manual 验收清单：")
        for check in checks:
            total += 1
            name = check.get("name", "unnamed")
            print(f"  📋 [需人工] {name}")
            results.append({"name": name, "status": "PENDING", "detail": "needs manual review", "actual": ""})
        needs_manual = True
    elif verify_type == "browser":
        print("  ⏳ Browser 类型暂不支持，降级为 manual")
        for check in checks:
            total += 1
            name = check.get("name", "unnamed")
            print(f"  📋 [需浏览器] {name}")
            results.append({"name": name, "status": "PENDING", "detail": "needs browser", "actual": ""})
        needs_browser = True
    else:
        print(f"  ⚠️ 未知的 verify 类型: {verify_type}")

    output = {
        "pass": failed == 0 and not needs_manual and not needs_browser,
        "total": total,
        "passed": passed,
        "failed": failed,
        "checks": results,
        "needs_manual": needs_manual,
        "needs_browser": needs_browser
    }

    with open(result_file, "w") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)

    print(f"__TOTAL__={total}")
    print(f"__PASSED__={passed}")
    print(f"__FAILED__={failed}")
    print(f"__NEEDS_MANUAL__={needs_manual}")
    print(f"__NEEDS_BROWSER__={needs_browser}")

if __name__ == "__main__":
    main()
