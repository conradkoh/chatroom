/**
 * CommitStatusIndicator — displays a status icon for CI/CD checks
 * with a popover showing individual check run details.
 */

'use client';

import { Check, XCircle, Clock, MinusCircle } from 'lucide-react';
import { memo } from 'react';

import type { CommitStatusSummary } from '../types/git';
import { getCheckStatusLabel } from '../utils/statusChecks';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

// ─── Types ────────────────────────────────────────────────────────────────────

interface CommitStatusIndicatorProps {
  status: CommitStatusSummary;
  /** When false, renders a static icon (no popover). Use inside other clickable containers. */
  interactive?: boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function getStatusIcon(state: string) {
  switch (state) {
    case 'success':
      return <Check size={13} className="text-chatroom-status-success" />;
    case 'failure':
      return <XCircle size={13} className="text-chatroom-status-error" />;
    case 'pending':
    case 'in_progress':
      return <Clock size={13} className="text-chatroom-status-warning" />;
    default:
      return <MinusCircle size={13} className="text-chatroom-text-muted" />;
  }
}

export function getConclusionIcon(conclusion: string | null, status: string) {
  if (status !== 'completed') {
    return <Clock size={11} className="text-chatroom-status-warning shrink-0" />;
  }
  switch (conclusion) {
    case 'success':
      return <Check size={11} className="text-chatroom-status-success shrink-0" />;
    case 'failure':
    case 'timed_out':
      return <XCircle size={11} className="text-chatroom-status-error shrink-0" />;
    case 'skipped':
    case 'cancelled':
      return <MinusCircle size={11} className="text-chatroom-text-muted shrink-0" />;
    default:
      return <MinusCircle size={11} className="text-chatroom-text-muted shrink-0" />;
  }
}

export function getConclusionLabel(conclusion: string | null, status: string): string {
  if (status !== 'completed') return status;
  return conclusion ?? 'unknown';
}

type CommitStatusCheckRun = CommitStatusSummary['checkRuns'][number];

/** A run is failing only when it has completed with a failure conclusion. */
export function isFailingCheckRun(run: CommitStatusCheckRun): boolean {
  return (
    run.status === 'completed' && (run.conclusion === 'failure' || run.conclusion === 'timed_out')
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

export const CommitStatusIndicator = memo(function CommitStatusIndicator({
  status,
  interactive = true,
}: CommitStatusIndicatorProps) {
  const icon = getStatusIcon(status.state);
  const title = `CI: ${status.state} (${status.totalCount} check${status.totalCount !== 1 ? 's' : ''})`;

  if (!interactive) {
    return (
      <span className="inline-flex items-center shrink-0" title={title}>
        {icon}
      </span>
    );
  }

  return (
    <Popover>
      <PopoverTrigger
        type="button"
        className="inline-flex items-center shrink-0 p-0 rounded-none hover:bg-chatroom-bg-hover/50 transition-colors"
        title={title}
      >
        {icon}
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-auto min-w-[220px] max-w-[320px] p-2">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 px-1 pb-1 border-b border-chatroom-border-strong">
            {getStatusIcon(status.state)}
            <span className="text-[11px] font-bold text-chatroom-text-primary uppercase tracking-wider">
              {status.state}
            </span>
            <span className="text-[10px] text-chatroom-text-muted ml-auto">
              {status.totalCount} check{status.totalCount !== 1 ? 's' : ''}
            </span>
          </div>
          {status.checkRuns.length > 0 ? (
            <div className="flex flex-col gap-0.5 max-h-[200px] overflow-y-auto">
              {status.checkRuns.map((run) => (
                <div key={run.name} className="flex items-center gap-1.5 px-1 py-0.5 text-[11px]">
                  {getConclusionIcon(run.conclusion, run.status)}
                  <span className="text-chatroom-text-primary truncate flex-1">{run.name}</span>
                  <span className="text-chatroom-text-muted text-[10px] shrink-0">
                    {getCheckStatusLabel(run)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <span className="text-[10px] text-chatroom-text-muted px-1 py-0.5">
              No check runs reported
            </span>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
});
