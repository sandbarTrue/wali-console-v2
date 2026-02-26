server:
  port: {{CONSOLE_PORT:-3900}}

agents:
  - id: "{{AGENT_ID:-main}}"
    name: "{{AGENT_NAME:-主力瓦力}}"
    gateway:
      url: "{{GATEWAY_URL:-ws://127.0.0.1:18789}}"
      token: "{{GATEWAY_TOKEN}}"
    connector:
      token: "{{CONNECTOR_TOKEN:-agent-token-change-me}}"

auth:
  console_token: "{{CONSOLE_TOKEN:-console-token-change-me}}"
