## MODIFIED Requirements

### Requirement: Real-time Crons Data
The crons page SHALL display real-time cron data from Gateway WebSocket API.

#### Scenario: Load crons
- **WHEN** crons page is loaded with connected Gateway
- **THEN** cron.list SHALL be called
- **AND** cron list SHALL be displayed

#### Scenario: Load run history
- **WHEN** cron is selected
- **THEN** cron.runs SHALL be called for that cron
- **AND** execution history SHALL be displayed

#### Scenario: Data refresh on reconnect
- **WHEN** WebSocket reconnects after disconnect
- **THEN** cron.list SHALL be called again

## ADDED Requirements

### Requirement: Manual Cron Trigger
The crons page SHALL allow manual triggering of cron jobs.

#### Scenario: Trigger cron
- **WHEN** user clicks Run button on a cron
- **THEN** cron.run SHALL be called with cron ID
- **AND** execution status SHALL be displayed

#### Scenario: Trigger feedback
- **WHEN** cron.run is called
- **THEN** loading state SHALL be shown
- **AND** success/error result SHALL be displayed

### Requirement: Cron Status Display
The crons page SHALL display cron execution status.

#### Scenario: Status indicator
- **WHEN** cron has recent execution
- **THEN** last execution status SHALL be displayed (success/failure)
- **AND** last execution time SHALL be shown
