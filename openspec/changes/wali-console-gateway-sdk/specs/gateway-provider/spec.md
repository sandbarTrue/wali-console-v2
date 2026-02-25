## ADDED Requirements

### Requirement: React Context Provider
The GatewayProvider SHALL provide GatewayClient instance to React component tree.

#### Scenario: Provider initialization
- **WHEN** GatewayProvider is mounted
- **THEN** GatewayClient SHALL be created with configured URL and token
- **AND** connection SHALL be attempted automatically

#### Scenario: Provider cleanup
- **WHEN** GatewayProvider is unmounted
- **THEN** WebSocket connection SHALL be closed
- **AND** all event listeners SHALL be removed

### Requirement: useGateway Hook
The useGateway hook SHALL provide access to the GatewayClient instance.

#### Scenario: Access client
- **WHEN** useGateway() is called inside GatewayProvider
- **THEN** SHALL return GatewayClient instance

#### Scenario: Access outside provider
- **WHEN** useGateway() is called outside GatewayProvider
- **THEN** SHALL throw descriptive error

### Requirement: useGatewayData Hook
The useGatewayData hook SHALL fetch and cache data from Gateway RPC methods.

#### Scenario: Initial data fetch
- **WHEN** useGatewayData(method, params) is called
- **THEN** SHALL call request(method, params) on GatewayClient
- **AND** SHALL return {data, loading, error} state

#### Scenario: Data refresh on reconnect
- **WHEN** WebSocket reconnects after disconnect
- **THEN** all useGatewayData queries SHALL be re-executed

#### Scenario: Loading state
- **WHEN** data is being fetched
- **THEN** loading SHALL be true
- **AND** data SHALL be null or previous value

### Requirement: useGatewayEvent Hook
The useGatewayEvent hook SHALL subscribe to Gateway events.

#### Scenario: Event subscription
- **WHEN** useGatewayEvent(event, handler) is called
- **THEN** handler SHALL be registered for the event
- **AND** handler SHALL be unregistered on component unmount

### Requirement: Connection State Exposure
The GatewayProvider SHALL expose connection state.

#### Scenario: Connection state update
- **WHEN** WebSocket connection state changes
- **THEN** connected state SHALL update accordingly
- **AND** components using hooks SHALL re-render

### Requirement: Health Snapshot
The GatewayProvider SHALL provide health information.

#### Scenario: Health data
- **WHEN** Gateway sends health event
- **THEN** health state SHALL be updated with received data
