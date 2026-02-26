#!/bin/bash
# screenshot-verify.sh - 部署后强制浏览器截图验证
# 用法: screenshot-verify.sh <url1> [url2] [url3] ...
# 输出: 截图文件路径列表 → /tmp/verify-screenshots/
# 退出码: 0=全部截图成功, 1=有失败
#
# 此脚本调用 openclaw browser CLI 截图
# 如果截图失败或文件为空 → 退出码 1 → 部署不通过

set -uo pipefail

SCREENSHOT_DIR="/tmp/verify-screenshots"
TIMESTAMP=$(date +%s)
mkdir -p "$SCREENSHOT_DIR"

if [ $# -eq 0 ]; then
  echo "用法: $0 <url1> [url2] ..."
  exit 1
fi

PASS=0
FAIL=0

for url in "$@"; do
  # Add cache-busting param
  if [[ "$url" == *"?"* ]]; then
    full_url="${url}&_v=${TIMESTAMP}"
  else
    full_url="${url}?_v=${TIMESTAMP}"
  fi
  
  filename=$(echo "$url" | sed 's|https\?://||;s|/|_|g;s|[^a-zA-Z0-9._-]|_|g')
  outfile="${SCREENSHOT_DIR}/${filename}-${TIMESTAMP}.png"
  
  echo "📸 ${full_url}"
  
  # Use node to call the openclaw browser API on port 18800
  node -e "
    const http = require('http');
    
    // Step 1: Open URL
    function apiCall(path, method, body) {
      return new Promise((resolve, reject) => {
        const opts = { hostname: '127.0.0.1', port: 18800, path, method, headers: { 'Content-Type': 'application/json' } };
        const req = http.request(opts, res => {
          let data = '';
          res.on('data', c => data += c);
          res.on('end', () => {
            try { resolve(JSON.parse(data)); } catch(e) { resolve(data); }
          });
        });
        req.on('error', reject);
        if (body) req.write(JSON.stringify(body));
        req.end();
      });
    }
    
    async function main() {
      try {
        // Navigate
        const nav = await apiCall('/api/navigate', 'POST', { url: '${full_url}' });
        
        // Wait for page load
        await new Promise(r => setTimeout(r, 3000));
        
        // Screenshot
        const ss = await apiCall('/api/screenshot', 'POST', { path: '${outfile}' });
        
        if (ss && !ss.error) {
          console.log('OK: ${outfile}');
          process.exit(0);
        } else {
          console.error('Screenshot failed:', JSON.stringify(ss));
          process.exit(1);
        }
      } catch(e) {
        console.error('Error:', e.message);
        process.exit(1);
      }
    }
    main();
  " 2>/dev/null
  
  if [ -f "$outfile" ] && [ -s "$outfile" ]; then
    echo "  ✅ 截图保存: $outfile"
    PASS=$((PASS + 1))
  else
    echo "  ❌ 截图失败或为空"
    FAIL=$((FAIL + 1))
  fi
done

echo ""
echo "验证结果: ✅ $PASS 通过 / ❌ $FAIL 失败"

if [ $FAIL -gt 0 ]; then
  echo "⚠️  有页面截图失败，部署验证不通过！"
  exit 1
fi

echo "✅ 全部页面截图验证通过"
exit 0
