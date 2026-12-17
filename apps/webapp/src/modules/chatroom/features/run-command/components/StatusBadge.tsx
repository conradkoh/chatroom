/**
 * StatusBadge — colored status pill for a command run status.
 * Pure presentational component.
 */

'use client';

import { Loader2, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';

import type { CommandRun } from '../types/run';

interface StatusBadgeProps {
  status: CommandRun['status'];
  terminationReason?: string;
  variant?: 'badge' | 'inline'; // default 'badge'
}

function getKilledConfig(terminationReason?: string) {
  switch (terminationReason) {
    case 'replaced':
      return { text: 'Replaced', color: 'text-chatroom-status-slow' };
    case 'daemon-restart':
      return { text: 'Daemon Restart', color: 'text-chatroom-status-warning' };
    case 'daemon-shutdown':
      return { text: 'Daemon Stopped', color: 'text-chatroom-status-warning' };
    case 'timeout-24h':
      return { text: 'Timed Out', color: 'text-chatroom-status-slow' };
    case 'user-clear-stuck':
      return { text: 'Cleared', color: 'text-chatroom-status-slow' };
    default:
      return { text: 'Killed', color: 'text-chatroom-status-slow' };
  }
}

export function StatusBadge({ status, terminationReason, variant = 'badge' }: StatusBadgeProps) {
  const killedConfig = getKilledConfig(terminationReason);
  const configs = {
    pending: {
      icon: Loader2,
      text: 'Pending',
      color: 'text-chatroom-status-warning',
      spin: true,
    },
    running: {
      icon: Loader2,
      text: 'Running',
      color: 'text-chatroom-status-info',
      spin: true,
    },
    completed: {
      icon: CheckCircle2,
      text: 'Completed',
      color: 'text-chatroom-status-success',
      spin: false,
    },
    failed: {
      icon: XCircle,
      text: 'Failed',
      color: 'text-chatroom-status-error',
      spin: false,
    },
    stopped: {
      icon: AlertTriangle,
      text: 'Stopped',
      color: 'text-chatroom-status-slow',
      spin: false,
    },
    killed: {
      icon: AlertTriangle,
      text: killedConfig.text,
      color: killedConfig.color,
      spin: false,
    },
  };
  const config = configs[status];
  const Icon = config.icon;

  return (
    <span
      className={`flex items-center gap-1 ${config.color} text-xs font-bold ${variant === 'inline' ? '' : 'uppercase tracking-wider'}`}
    >
      <Icon size={12} className={config.spin ? 'animate-spin motion-reduce:animate-none' : ''} />
      {config.text}
    </span>
  );
}
