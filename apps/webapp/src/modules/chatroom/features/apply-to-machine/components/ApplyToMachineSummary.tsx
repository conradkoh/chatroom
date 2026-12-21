'use client';

import { X } from 'lucide-react';

import {
  APPLY_TO_MACHINE_COPY,
  describeApplyToMachineSummary,
  type ApplyToMachineSummaryRow,
} from '../lib/applyToMachineCopy';
import type { ApplyToMachineResult } from '../types/applyToMachine';

import { cn } from '@/lib/utils';

export interface ApplyToMachineSummaryProps {
  result: Extract<ApplyToMachineResult, { outcome: 'complete' }>;
  onDismiss: () => void;
}

function SummaryHeader({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-chatroom-border bg-chatroom-bg-tertiary px-2 py-1.5">
      <p className="min-w-0 text-[10px] font-bold uppercase tracking-wider text-chatroom-text-primary">
        {APPLY_TO_MACHINE_COPY.summaryHeader}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={APPLY_TO_MACHINE_COPY.summaryDismiss}
        data-testid="apply-to-machine-summary-dismiss"
        className="-m-1 shrink-0 p-1 text-chatroom-text-muted transition-colors hover:text-chatroom-text-primary"
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}

function SummaryRow({ row }: { row: ApplyToMachineSummaryRow }) {
  return (
    <li
      data-testid={`apply-to-machine-summary-row-${row.chatroomId}`}
      className="text-[10px] leading-4"
    >
      <span className="font-bold uppercase tracking-wide text-chatroom-text-primary">
        {row.displayName}
      </span>
      <span className={cn('ml-1.5 font-mono font-bold', row.labelClassName)}>{row.label}</span>
      {row.reason ? (
        <span className={cn('ml-1 break-words', row.reasonClassName)}>— {row.reason}</span>
      ) : null}
      {row.failedRoles.map((failed) => (
        <span
          key={failed.role}
          className="mt-0.5 block break-words pl-2 text-chatroom-status-error"
        >
          {failed.role} — {failed.reason}
        </span>
      ))}
    </li>
  );
}

/** Surface 4: the inline per-chatroom apply outcome below the preset row. */
export function ApplyToMachineSummary({ result, onDismiss }: ApplyToMachineSummaryProps) {
  const view = describeApplyToMachineSummary(result);
  return (
    <div
      role={view.hasFailure ? 'alert' : 'status'}
      data-testid="apply-to-machine-summary"
      data-tone={view.hasFailure ? 'error' : 'success'}
      className={cn(
        'mx-3 my-2 border',
        view.hasFailure ? 'border-chatroom-status-error/40' : 'border-chatroom-border'
      )}
    >
      <SummaryHeader onDismiss={onDismiss} />
      <p className="px-2 pt-1.5 text-[10px] leading-4 text-chatroom-text-secondary">
        {view.countsLine}
      </p>
      <ul className="max-h-[7.5rem] space-y-1 overflow-y-auto px-2 py-1.5">
        {view.rows.map((row) => (
          <SummaryRow key={row.chatroomId} row={row} />
        ))}
      </ul>
    </div>
  );
}
