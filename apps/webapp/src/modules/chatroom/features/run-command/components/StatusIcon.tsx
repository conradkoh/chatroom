/**
 * StatusIcon — lucide-react icon mapped to a command run status.
 * Pure presentational component.
 */

'use client';

import { Loader2, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';

import type { CommandRun } from '../types/run';

interface StatusIconProps {
  status: CommandRun['status'];
}

export function StatusIcon({ status }: StatusIconProps) {
  switch (status) {
    case 'pending':
      return (
        <Loader2
          size={12}
          className="animate-spin motion-reduce:animate-none text-chatroom-status-warning"
        />
      );
    case 'running':
      return (
        <Loader2
          size={12}
          className="animate-spin motion-reduce:animate-none text-chatroom-status-info"
        />
      );
    case 'completed':
      return <CheckCircle2 size={12} className="text-chatroom-status-success" />;
    case 'failed':
      return <XCircle size={12} className="text-chatroom-status-error" />;
    case 'stopped':
      return <AlertTriangle size={12} className="text-chatroom-status-slow" />;
    case 'killed':
      return <AlertTriangle size={12} className="text-chatroom-status-slow" />;
  }
}
