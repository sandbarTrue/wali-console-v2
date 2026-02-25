## MODIFIED Requirements

### Requirement: Real-time Skills Data
The skills page SHALL display real-time skills data from Gateway WebSocket API.

#### Scenario: Load skills
- **WHEN** skills page is loaded with connected Gateway
- **THEN** skills.status SHALL be called
- **AND** skills list SHALL be displayed

#### Scenario: Skill details
- **WHEN** skills data is received
- **THEN** each skill SHALL display:
  - Skill name
  - Status (installed/not installed)
  - Version (if available)

#### Scenario: Data refresh on reconnect
- **WHEN** WebSocket reconnects after disconnect
- **THEN** skills.status SHALL be called again

## ADDED Requirements

### Requirement: Skill Actions
The skills page SHALL support skill management actions.

#### Scenario: Install skill
- **WHEN** user clicks Install on a skill
- **THEN** skills.install SHALL be called
- **AND** installation progress SHALL be displayed

#### Scenario: Update skill
- **WHEN** update is available for a skill
- **THEN** Update button SHALL be shown
- **AND** clicking Update SHALL call skills.update
