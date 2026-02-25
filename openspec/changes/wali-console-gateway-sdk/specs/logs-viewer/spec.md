## ADDED Requirements

### Requirement: Real-time Log Stream
The logs viewer SHALL display real-time log entries.

#### Scenario: Subscribe to logs
- **WHEN** logs page is loaded
- **THEN** logs.tail SHALL be called to start log stream
- **AND** new log entries SHALL be displayed as they arrive

#### Scenario: Unsubscribe on unmount
- **WHEN** user navigates away from logs page
- **THEN** log subscription SHALL be cancelled

### Requirement: Log Entry Display
Each log entry SHALL display relevant information.

#### Scenario: Log format
- **WHEN** log entry is received
- **THEN** SHALL display timestamp, level, and message
- **AND** different log levels SHALL have distinct styling

#### Scenario: Timestamp formatting
- **WHEN** log timestamp is displayed
- **THEN** SHALL be formatted in local time with readable format

### Requirement: Log Filtering
The logs viewer SHALL support filtering by log level.

#### Scenario: Filter by level
- **WHEN** user selects specific log level
- **THEN** only entries matching that level SHALL be displayed

### Requirement: Log Volume Management
The logs viewer SHALL manage memory for high-volume logs.

#### Scenario: Log limit
- **WHEN** more than 1000 log entries are received
- **THEN** oldest entries SHALL be removed from display

#### Scenario: Auto-scroll
- **WHEN** user is at bottom of log list
- **THEN** new entries SHALL auto-scroll into view
- **AND** WHEN user has scrolled up
- **THEN** auto-scroll SHALL be disabled
