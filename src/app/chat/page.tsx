'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useConsole } from '@/lib/console-provider';
import Card from '@/components/Card';

interface Session {
  key: string;
  kind: string;
  displayName?: string;
  channel?: string;
  updatedAt?: number;
  sessionId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  toolCalls?: ToolCall[];
}

interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'pending' | 'running' | 'completed' | 'failed';
}

interface ChatPayload {
  type: 'start' | 'chunk' | 'tool_call' | 'complete' | 'error';
  sessionId?: string;
  messageId?: string;
  content?: string;
  toolCall?: ToolCall;
  error?: string;
}

export default function ChatPage() {
  const { client, connected, command } = useConsole();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentSessionKey, setCurrentSessionKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Load sessions list
  useEffect(() => {
    if (!connected) return;

    async function loadSessions() {
      try {
        const result = await command<{ sessions: Session[] }>('main', 'sessions.list', {});
        if (result?.sessions) {
          setSessions(result.sessions);
          if (!currentSessionKey && result.sessions.length > 0) {
            setCurrentSessionKey(result.sessions[0].key);
          }
        }
      } catch (err) {
        console.error('Failed to load sessions:', err);
      }
    }

    loadSessions();
  }, [connected, command, currentSessionKey]);

  // Load chat history when session changes
  useEffect(() => {
    if (!connected || !currentSessionKey) return;

    async function loadHistory() {
      try {
        setIsLoading(true);
        const result = await command<{ messages: Message[] }>('main', 'chat.history', {
          sessionKey: currentSessionKey,
          limit: 50,
        });
        setMessages(result?.messages || []);
      } catch (err) {
        console.error('Failed to load history:', err);
        setMessages([]);
      } finally {
        setIsLoading(false);
      }
    }

    loadHistory();
  }, [connected, currentSessionKey, command]);

  // Handle chat events
  const handleChatEvent = useCallback((payload: ChatPayload) => {
    if (payload.sessionId && currentSessionKey && payload.sessionId !== currentSessionKey) return;

    switch (payload.type) {
      case 'start':
        setStreamingMessageId(payload.messageId || null);
        setStreamingContent('');
        setIsLoading(true);
        break;

      case 'chunk':
        if (payload.content) {
          setStreamingContent(prev => prev + payload.content);
        }
        break;

      case 'tool_call':
        if (payload.messageId && payload.toolCall) {
          setMessages(prev => {
            const msg = prev.find(m => m.id === payload.messageId);
            if (msg) {
              return prev.map(m =>
                m.id === payload.messageId
                  ? { ...m, toolCalls: [...(m.toolCalls || []), payload.toolCall!] }
                  : m
              );
            }
            return prev;
          });
        }
        break;

      case 'complete':
        if (payload.messageId) {
          const newMessage: Message = {
            id: payload.messageId,
            role: 'assistant',
            content: streamingContent,
            timestamp: new Date().toISOString(),
          };
          setMessages(prev => [...prev, newMessage]);
          setStreamingContent('');
          setStreamingMessageId(null);
          setIsLoading(false);
        }
        break;

      case 'error':
        console.error('Chat error:', payload.error);
        setIsLoading(false);
        setStreamingContent('');
        setStreamingMessageId(null);
        break;
    }
  }, [currentSessionKey, streamingContent]);

  // Subscribe to chat events via ConsoleClient
  useEffect(() => {
    if (!client) return;
    const unsubscribe = client.on('event.main', (evt: any) => {
      if (evt?.event === 'chat') handleChatEvent(evt.payload as ChatPayload);
    });
    return unsubscribe;
  }, [client, handleChatEvent]);

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent]);

  // Send message
  const sendMessage = async () => {
    if (!input.trim() || !connected || !currentSessionKey || isLoading) return;

    const userMessage: Message = {
      id: `temp-${Date.now()}`,
      role: 'user',
      content: input.trim(),
      timestamp: new Date().toISOString(),
    };

    setMessages(prev => [...prev, userMessage]);
    const messageContent = input.trim();
    setInput('');

    try {
      await command('main', 'chat.send', {
        sessionKey: currentSessionKey,
        text: messageContent,
      });
    } catch (err) {
      console.error('Failed to send message:', err);
    }
  };

  // Abort streaming
  const handleAbort = async () => {
    if (!currentSessionKey || !streamingMessageId) return;

    try {
      await command('main', 'chat.abort', {
        sessionKey: currentSessionKey,
        messageId: streamingMessageId,
      });
      setStreamingContent('');
      setStreamingMessageId(null);
      setIsLoading(false);
    } catch (err) {
      console.error('Failed to abort:', err);
    }
  };

  // Create new session
  const createNewSession = async () => {
    try {
      const result = await command<{ session: Session }>('main', 'sessions.create', {
        name: `New Chat ${sessions.length + 1}`,
      });
      if (result?.session) {
        setSessions(prev => [result.session, ...prev]);
        setCurrentSessionKey(result.session.key);
        setMessages([]);
      }
    } catch (err) {
      console.error('Failed to create session:', err);
    }
  };

  // Format timestamp
  const formatTime = (ts: string) => {
    return new Date(ts).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="flex h-[calc(100vh-4rem)] gap-4">
      {/* Session List */}
      <div className="w-64 shrink-0 hidden md:block">
        <Card className="h-full flex flex-col" hover={false}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-white">Sessions</h2>
            <button
              onClick={createNewSession}
              disabled={!connected}
              className="text-xs px-2 py-1 rounded bg-purple-500/20 text-purple-400 hover:bg-purple-500/30 disabled:opacity-50"
            >
              + New
            </button>
          </div>
          <div className="flex-1 overflow-y-auto space-y-1">
            {sessions.map(session => (
              <button
                key={session.key}
                onClick={() => setCurrentSessionKey(session.key)}
                className={`w-full text-left px-3 py-2 rounded-lg text-xs transition-colors ${
                  currentSessionKey === session.key
                    ? 'bg-purple-500/20 text-purple-400 border border-purple-500/30'
                    : 'text-[#8b949e] hover:bg-[#21262d] hover:text-white'
                }`}
              >
                <div className="font-medium truncate">{session.displayName || session.key}</div>
                <div className="text-[10px] text-[#6e7681] mt-0.5">
                  {session.totalTokens ? `${session.totalTokens} tokens` : (session.updatedAt ? new Date(session.updatedAt).toLocaleString('zh-CN') : '')}
                </div>
              </button>
            ))}
            {sessions.length === 0 && (
              <div className="text-center text-[#6e7681] text-xs py-8">
                No sessions yet
              </div>
            )}
          </div>
        </Card>
      </div>

      {/* Chat Panel */}
      <div className="flex-1 flex flex-col min-w-0">
        <Card className="flex-1 flex flex-col" hover={false}>
          {/* Messages */}
          <div className="flex-1 overflow-y-auto space-y-4 mb-4">
            {isLoading && messages.length === 0 && (
              <div className="text-center text-[#6e7681] text-sm py-8">
                Loading...
              </div>
            )}

            {messages.map(msg => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[80%] rounded-lg px-4 py-2 ${
                    msg.role === 'user'
                      ? 'bg-purple-500/20 text-white'
                      : 'bg-[#21262d] text-[#c9d1d9]'
                  }`}
                >
                  <div className="text-xs text-[#6e7681] mb-1">
                    {msg.role === 'user' ? 'You' : 'Assistant'} · {formatTime(msg.timestamp)}
                  </div>
                  <div className="text-sm whitespace-pre-wrap prose prose-invert prose-sm max-w-none">
                    {typeof msg.content === 'string'
                      ? msg.content
                      : Array.isArray(msg.content)
                        ? (msg.content as any[]).map((block: any, i: number) =>
                            block.type === 'text' ? <span key={i}>{block.text}</span>
                            : block.type === 'image' ? <span key={i} className="text-xs text-blue-400">[📷 image]</span>
                            : null
                          ).filter(Boolean)
                        : JSON.stringify(msg.content)}
                  </div>
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {msg.toolCalls.map(tc => (
                        <div
                          key={tc.id}
                          className="text-[10px] px-2 py-1 rounded bg-amber-500/10 text-amber-400 border border-amber-500/30"
                        >
                          🔧 {tc.name} ({tc.status}) {tc.arguments ? `· ${JSON.stringify(tc.arguments).slice(0, 100)}...` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {/* Streaming message */}
            {streamingContent && (
              <div className="flex justify-start">
                <div className="max-w-[80%] rounded-lg px-4 py-2 bg-[#21262d] text-[#c9d1d9]">
                  <div className="text-xs text-[#6e7681] mb-1">Assistant · typing...</div>
                  <div className="text-sm whitespace-pre-wrap">{typeof streamingContent === 'string'
                    ? streamingContent
                    : Array.isArray(streamingContent)
                      ? (streamingContent as any[]).map((b: any, i: number) => b.type === 'text' ? <span key={i}>{b.text}</span> : null).filter(Boolean)
                      : JSON.stringify(streamingContent)}</div>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <div className="border-t border-[#30363d] pt-4">
            <div className="flex gap-2">
              <textarea
                ref={inputRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
                placeholder={connected ? 'Type a message...' : 'Connecting...'}
                disabled={!connected || isLoading}
                className="flex-1 bg-[#0d1117] border border-[#30363d] rounded-lg px-4 py-2 text-sm text-white placeholder-[#6e7681] resize-none focus:outline-none focus:border-purple-500 disabled:opacity-50"
                rows={2}
              />
              <div className="flex flex-col gap-2">
                {isLoading && streamingMessageId ? (
                  <button
                    onClick={handleAbort}
                    className="px-4 py-2 rounded-lg bg-red-500/20 text-red-400 hover:bg-red-500/30 text-sm font-medium"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    onClick={sendMessage}
                    disabled={!connected || !input.trim() || isLoading}
                    className="px-4 py-2 rounded-lg bg-purple-500/20 text-purple-400 hover:bg-purple-500/30 disabled:opacity-50 text-sm font-medium"
                  >
                    Send
                  </button>
                )}
              </div>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
