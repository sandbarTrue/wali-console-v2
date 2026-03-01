#!/bin/bash
# ⚠️ DEPRECATED: 通知已统一走 event-daemon IM API，此脚本不再使用
# 飞书通知脚本（私信模式）
# 用法: feishu-webhook.sh "消息内容"
# 默认发私信给搞钱大王，加 --webhook 走 PainRadar 群 webhook

export PATH=/root/.nvm/versions/node/v24.10.0/bin:$PATH

CEO_OPEN_ID="ou_527bdc608e85214fb4849d3d2613bb55"
PAINRADAR_WEBHOOK="https://open.larkoffice.com/open-apis/bot/v2/hook/4c1aafca-75c6-413e-94f5-5e917348ba12"

USE_WEBHOOK=false
MSG=""
for arg in "$@"; do
  if [ "$arg" = "--webhook" ]; then
    USE_WEBHOOK=true
  else
    MSG="$arg"
  fi
done

if [ -z "$MSG" ]; then
  echo "Usage: $0 <message> [--webhook]"
  exit 1
fi

if [ "$USE_WEBHOOK" = true ]; then
  # PainRadar 群 webhook
  curl -s -X POST "$PAINRADAR_WEBHOOK" \
    -H "Content-Type: application/json" \
    -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"$MSG\"}}" 2>/dev/null
else
  # 私信搞钱大王
  APP_ID=$(node -e "const c=require('/root/.openclaw/openclaw.json'); console.log(c.channels?.feishu?.appId || '')")
  APP_SECRET=$(node -e "const c=require('/root/.openclaw/openclaw.json'); console.log(c.channels?.feishu?.appSecret || '')")
  TOKEN=$(curl -s -X POST 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal' \
    -H 'Content-Type: application/json' \
    -d "{\"app_id\":\"$APP_ID\",\"app_secret\":\"$APP_SECRET\"}" | node -e "process.stdin.on('data',d=>console.log(JSON.parse(d).tenant_access_token))")

  curl -s -X POST "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id" \
    -H "Authorization: Bearer $TOKEN" \
    -H "Content-Type: application/json" \
    -d "{\"receive_id\":\"$CEO_OPEN_ID\",\"msg_type\":\"text\",\"content\":\"{\\\"text\\\":\\\"$MSG\\\"}\"}" 2>/dev/null
fi
