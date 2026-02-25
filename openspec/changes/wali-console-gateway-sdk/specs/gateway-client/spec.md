## ADDED Requirements

### Requirement: WebSocket Connection Management
The GatewayClient SHALL establish and manage WebSocket connections to the OpenClaw Gateway.

#### Scenario: Successful connection
- **WHEN** connect() is called with valid URL and token
- **THEN** WebSocket connection SHALL be established to ws://127.0.0.1:18789
- **AND** client SHALL receive connect.challenge event
- **AND** client SHALL send connect request with token
- **AND** client SHALL receive hello-ok response

#### Scenario: Connection with custom URL
- **WHEN** connect() is called with custom gatewayUrl from URL parameter
- **THEN** connection SHALL be established to the custom URL

### Requirement: Authentication Handshake
The GatewayClient SHALL complete the Gateway authentication handshake after WebSocket connection.

#### Scenario: Challenge-response authentication
- **WHEN** connect.challenge event is received
- **THEN** client SHALL send connect request with:
  - minProtocol: 3, maxProtocol: 3
  - client.id: "wali-console"
  - role: "operator"
  - scopes: ["operator.read", "operator.write"]
  - auth.token: configured token

### Requirement: RPC Request-Response
The GatewayClient SHALL support request-response RPC pattern over WebSocket.

#### Scenario: Successful RPC call
- **WHEN** request<T>(method, params) is called
- **THEN** client SHALL send {type:"req", id:uuid, method, params}
- **AND** client SHALL resolve with payload when {type:"res", id, ok:true} is received
- **AND** client SHALL reject with error when {type:"res", id, ok:false} is received

#### Scenario: Request timeout
- **WHEN** no response is received within 30 seconds
- **THEN** request SHALL reject with timeout error

### Requirement: Event Subscription
The GatewayClient SHALL support subscribing to Gateway events.

#### Scenario: Subscribe to event
- **WHEN** on(event, handler) is called
- **THEN** handler SHALL be called when {type:"event", event, payload} is received

#### Scenario: Multiple handlers
- **WHEN** multiple handlers are registered for same event
- **THEN** all handlers SHALL be called in registration order

### Requirement: Automatic Reconnection
The GatewayClient SHALL automatically reconnect when connection is lost.

#### Scenario: Reconnect on disconnect
- **WHEN** WebSocket connection is lost
- **THEN** client SHALL attempt reconnection after 800ms
- **AND** subsequent attempts SHALL use exponential backoff (1.6s, 3.2s, ...)
- **AND** maximum retry interval SHALL be 30 seconds

#### Scenario: Reconnect with fresh handshake
- **WHEN** reconnection succeeds
- **THEN** client SHALL perform full authentication handshake

### Requirement: Connection State
The GatewayClient SHALL expose current connection state.

#### Scenario: Query connection state
- **WHEN** connected getter is accessed
- **THEN** SHALL return true if WebSocket is open and authenticated
- **AND** SHALL return false otherwise

### Requirement: Heartbeat Response
The GatewayClient SHALL respond to Gateway heartbeat events.

#### Scenario: Tick event handling
- **WHEN** tick event is received from Gateway
- **THEN** client SHALL respond appropriately to maintain connection
