## 1. Gateway Client SDK

- [ ] 1.1 Create GatewayClient class with EventEmitter pattern (`src/lib/gateway-client.ts`)
- [ ] 1.2 Implement WebSocket connection management (connect, disconnect)
- [ ] 1.3 Implement authentication handshake (connect.challenge → connect request → hello-ok)
- [ ] 1.4 Implement RPC request-response pattern with UUID correlation
- [ ] 1.5 Implement event subscription (on, off, once methods)
- [ ] 1.6 Implement automatic reconnection with exponential backoff
- [ ] 1.7 Implement heartbeat/tick event handling
- [ ] 1.8 Add TypeScript type definitions for Gateway messages

## 2. Gateway Provider (React Context)

- [ ] 2.1 Create GatewayContext and GatewayProvider component (`src/lib/gateway-provider.tsx`)
- [ ] 2.2 Implement useGateway hook for client access
- [ ] 2.3 Implement useGatewayData hook for data fetching with caching
- [ ] 2.4 Implement useGatewayEvent hook for event subscription
- [ ] 2.5 Add connection state management (connected, connecting, disconnected)
- [ ] 2.6 Add health snapshot state
- [ ] 2.7 Implement URL parameter configuration (?gatewayUrl, ?token)

## 3. Layout and Navigation

- [ ] 3.1 Update basePath to /console in next.config.js
- [ ] 3.2 Create ConnectionIndicator component (`src/components/ConnectionIndicator.tsx`)
- [ ] 3.3 Update layout.tsx with new navigation items (Chat, Logs, Config)
- [ ] 3.4 Add connection status indicator to header/sidebar
- [ ] 3.5 Update Sidebar component with new pages

## 4. Dashboard Page Refactor

- [ ] 4.1 Convert page.tsx to client component with useGateway hooks
- [ ] 4.2 Replace fetch stats.json with models.list call
- [ ] 4.3 Add usage.cost for cost overview
- [ ] 4.4 Add sessions.list for active sessions
- [ ] 4.5 Add cron.status for cron health
- [ ] 4.6 Add skills.status for skills status
- [ ] 4.7 Add channels.status for channel status
- [ ] 4.8 Add health event subscription

## 5. Models Page Refactor

- [ ] 5.1 Convert models/page.tsx to use useGatewayData
- [ ] 5.2 Replace static data with models.list call
- [ ] 5.3 Update ModelRanking component for real-time data

## 6. Crons Page Refactor

- [ ] 6.1 Convert crons/page.tsx to use useGateway hooks
- [ ] 6.2 Replace static data with cron.list call
- [ ] 6.3 Add cron.runs for execution history
- [ ] 6.4 Add manual trigger button with cron.run call
- [ ] 6.5 Add execution status display

## 7. Skills Page Refactor

- [ ] 7.1 Convert skills/page.tsx to use useGatewayData
- [ ] 7.2 Replace static data with skills.status call

## 8. Chat Page (New)

- [ ] 8.1 Create chat/page.tsx with "use client" directive
- [ ] 8.2 Create ChatPanel component (`src/components/ChatPanel.tsx`)
- [ ] 8.3 Implement message input with send functionality
- [ ] 8.4 Implement chat.history loading
- [ ] 8.5 Implement chat.send non-blocking call
- [ ] 8.6 Implement chat event streaming with real-time display
- [ ] 8.7 Implement agent event handling for tool calls
- [ ] 8.8 Implement chat.abort stop button
- [ ] 8.9 Add Markdown rendering with react-markdown
- [ ] 8.10 Implement session list sidebar with sessions.list
- [ ] 8.11 Implement session switching and sessions.patch for rename

## 9. Logs Page (New)

- [ ] 9.1 Create logs/page.tsx with "use client" directive
- [ ] 9.2 Implement logs.tail subscription
- [ ] 9.3 Implement log entry display with timestamp and level
- [ ] 9.4 Implement log level filtering
- [ ] 9.5 Implement auto-scroll and log volume management
- [ ] 9.6 Implement unsubscribe on unmount

## 10. Config Page (New)

- [ ] 10.1 Create config/page.tsx with "use client" directive
- [ ] 10.2 Implement config.get for displaying configuration
- [ ] 10.3 Implement config.schema for field types
- [ ] 10.4 Implement config.set for saving changes
- [ ] 10.5 Implement config.apply for applying changes
- [ ] 10.6 Add form validation and feedback

## 11. Testing and Polish

- [ ] 11.1 Test connection flow with local Gateway
- [ ] 11.2 Test reconnection behavior
- [ ] 11.3 Test all pages with real Gateway data
- [ ] 11.4 Test URL parameter configuration
- [ ] 11.5 Build and verify static export works
- [ ] 11.6 Update environment variable documentation
