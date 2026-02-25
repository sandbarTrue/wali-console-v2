## ADDED Requirements

### Requirement: Message Input
The chat interface SHALL provide a message input field.

#### Scenario: Send message
- **WHEN** user types message and presses Enter or clicks Send
- **THEN** chat.send SHALL be called with message content
- **AND** input field SHALL be cleared

#### Scenario: Empty message prevention
- **WHEN** user attempts to send empty message
- **THEN** message SHALL NOT be sent

### Requirement: Message List Display
The chat interface SHALL display conversation history.

#### Scenario: Load history
- **WHEN** chat page is loaded
- **THEN** chat.history SHALL be called to fetch recent messages
- **AND** messages SHALL be displayed in chronological order

#### Scenario: Markdown rendering
- **WHEN** message contains Markdown formatting
- **THEN** message SHALL be rendered as formatted Markdown

### Requirement: Streaming Response
The chat interface SHALL display streaming responses in real-time.

#### Scenario: Stream chunks
- **WHEN** chat event is received with content chunk
- **THEN** chunk SHALL be appended to current response
- **AND** UI SHALL update in real-time

#### Scenario: Stream completion
- **WHEN** chat event indicates completion
- **THEN** complete message SHALL be added to history
- **AND** streaming state SHALL end

### Requirement: Abort Functionality
The chat interface SHALL allow aborting ongoing responses.

#### Scenario: Abort button
- **WHEN** response is streaming
- **THEN** Stop button SHALL be visible
- **AND** clicking Stop SHALL call chat.abort

#### Scenario: After abort
- **WHEN** chat.abort is called
- **THEN** streaming SHALL stop
- **AND** partial response SHALL be preserved in history

### Requirement: Tool Call Display
The chat interface SHALL display tool/agent call information.

#### Scenario: Tool call card
- **WHEN** agent event is received with tool call
- **THEN** tool call card SHALL be displayed
- **AND** card SHALL show tool name and parameters

### Requirement: Session Management
The chat interface SHALL support multiple sessions.

#### Scenario: Session list
- **WHEN** sidebar is visible
- **THEN** sessions.list SHALL be called
- **AND** sessions SHALL be displayed in list

#### Scenario: Switch session
- **WHEN** user clicks on a session
- **THEN** chat.history SHALL be loaded for that session

#### Scenario: Rename session
- **WHEN** user renames a session
- **THEN** sessions.patch SHALL be called with new name
