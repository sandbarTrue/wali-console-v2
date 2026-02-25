## MODIFIED Requirements

### Requirement: Real-time Models Data
The models page SHALL display real-time model data from Gateway WebSocket API.

#### Scenario: Load models
- **WHEN** models page is loaded with connected Gateway
- **THEN** models.list SHALL be called
- **AND** model list SHALL be displayed with usage statistics

#### Scenario: Model details
- **WHEN** model data is received
- **THEN** each model SHALL display:
  - Model name/ID
  - Provider
  - Usage count
  - Cost (if available)

#### Scenario: Data refresh on reconnect
- **WHEN** WebSocket reconnects after disconnect
- **THEN** models.list SHALL be called again

## ADDED Requirements

### Requirement: Model Ranking
The models page SHALL display models ranked by usage.

#### Scenario: Sort by usage
- **WHEN** models are displayed
- **THEN** models SHALL be sorted by usage count descending
