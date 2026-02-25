## ADDED Requirements

### Requirement: Configuration Display
The config page SHALL display current Gateway configuration.

#### Scenario: Load configuration
- **WHEN** config page is loaded
- **THEN** config.get SHALL be called
- **AND** configuration SHALL be displayed in readable format

#### Scenario: Configuration schema
- **WHEN** config page is loaded
- **THEN** config.schema SHALL be called
- **AND** schema SHALL be used to determine field types and validation

### Requirement: Configuration Editing
The config page SHALL allow editing configuration values.

#### Scenario: Edit field
- **WHEN** user modifies a configuration field
- **THEN** field SHALL be marked as modified
- **AND** Save button SHALL become active

#### Scenario: Save configuration
- **WHEN** user clicks Save
- **THEN** config.set SHALL be called with modified values
- **AND** success/error feedback SHALL be displayed

### Requirement: Configuration Application
The config page SHALL support applying configuration changes.

#### Scenario: Apply changes
- **WHEN** user clicks Apply
- **THEN** config.apply SHALL be called
- **AND** Gateway SHALL reload with new configuration

### Requirement: Configuration Validation
The config page SHALL validate configuration before saving.

#### Scenario: Validation error
- **WHEN** user enters invalid value
- **THEN** validation error SHALL be displayed
- **AND** Save SHALL be disabled until error is fixed
