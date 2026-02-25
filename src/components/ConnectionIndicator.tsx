'use client';

import { useConnectionState } from '@/lib/gateway-provider';

interface ConnectionIndicatorProps {
  showLabel?: boolean;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export default function ConnectionIndicator({
  showLabel = true,
  size = 'md',
  className = '',
}: ConnectionIndicatorProps) {
  const { state, connected, label, color } = useConnectionState();

  const dotSizeClass = {
    sm: 'w-1.5 h-1.5',
    md: 'w-2 h-2',
    lg: 'w-2.5 h-2.5',
  }[size];

  const dotColorClass = {
    disconnected: 'bg-red-500',
    connecting: 'bg-yellow-500 animate-pulse',
    authenticating: 'bg-yellow-500 animate-pulse',
    connected: 'bg-green-500',
    reconnecting: 'bg-orange-500 animate-pulse',
  }[state];

  return (
    <div className={`inline-flex items-center gap-1.5 ${className}`}>
      <span
        className={`${dotSizeClass} ${dotColorClass} rounded-full`}
        title={label}
      />
      {showLabel && (
        <span className={`text-xs font-medium ${color}`}>
          {label}
        </span>
      )}
    </div>
  );
}
