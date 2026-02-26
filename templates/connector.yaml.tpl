agent:
  id: "{{AGENT_ID:-main}}"
  name: "{{AGENT_NAME:-主力瓦力}}"

hub:
  url: "{{HUB_URL:-wss://console.example.com/ws/agent}}"
  token: "{{CONNECTOR_TOKEN:-agent-token-change-me}}"

gateway:
  url: "{{GATEWAY_URL:-ws://127.0.0.1:18789}}"
  token: "{{GATEWAY_TOKEN}}"

sync:
  full_interval: 300
  delta_interval: 10
  heartbeat_interval: 15
