## MODIFIED Requirements

### Requirement: Real-time Dashboard Data
The dashboard SHALL display real-time data from Gateway WebSocket API.

#### Scenario: Load dashboard data
- **WHEN** dashboard page is loaded with connected Gateway
- **THEN** following data SHALL be fetched via WebSocket:
  - models.list for model statistics
  - usage.cost for cost overview
  - sessions.list for active sessions
  - cron.status for cron health
  - skills.status for skills status
  - channels.status for channel status

#### Scenario: Connection indicator
- **WHEN** dashboard is displayed
- **THEN** connection status indicator SHALL be visible
- **AND** green dot SHALL indicate connected state
- **AND** red dot SHALL indicate disconnected state

#### Scenario: Data refresh on reconnect
- **WHEN** WebSocket reconnects after disconnect
- **THEN** all dashboard data SHALL be refreshed

## ADDED Requirements

### Requirement: System Health Display
The dashboard SHALL display Gateway system health.

#### Scenario: Health event
- **WHEN** health event is received from Gateway
- **THEN** system health status SHALL be updated
- **AND** health metrics SHALL be displayed

### Requirement: URL Parameter Configuration
The dashboard SHALL support Gateway URL configuration via URL parameters.

#### Scenario: Custom gateway URL
- **WHEN** URL contains ?gatewayUrl=ws://xxx
- **THEN** connection SHALL be attempted to specified URL

#### Scenario: Custom token
- **WHEN** URL contains ?token=yyy
- **THEN** token SHALL be used for authentication
