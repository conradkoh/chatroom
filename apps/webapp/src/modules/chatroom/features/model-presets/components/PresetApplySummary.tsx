'use client';

import { X } from 'lucide-react';

import {
  describePresetApplySummary,
  type PresetApplySummaryModel,
  type PresetApplySummaryRow,
} from '../lib/presetCopy';

import { cn } from '@/lib/utils';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export interface PresetApplySummaryProps {
  summary: PresetApplySummaryModel;
  onDismiss: () => void;
}

function SummaryHeader({ name, onDismiss }: { name: string; onDismiss: () => void }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b border-chatroom-border bg-chatroom-bg-tertiary px-2 py-1.5">
      <p className={`min-w-0 ${chatroomLabelClassName} text-chatroom-text-primary`}>
        Applied “{name}”
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss apply summary"
        data-testid="preset-apply-summary-dismiss"
        className="-m-1 shrink-0 p-1 text-chatroom-text-muted transition-colors hover:text-chatroom-text-primary"
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

function SummaryRows({ rows }: { rows: readonly PresetApplySummaryRow[] }) {
  if (rows.length === 0) return null;
  return (
    <ul className="max-h-[7.5rem] space-y-1 overflow-y-auto px-2 py-1.5">
      {rows.map((row) => (
        <li
          key={row.role}
          data-testid={`preset-summary-slot-${row.role}`}
          className="text-[10px] leading-4"
        >
          <span className="font-bold uppercase tracking-wide text-chatroom-text-primary">
            {row.role}
          </span>
          <span className={cn('ml-1.5 font-mono font-bold', row.className)}>{row.label}</span>
          {row.reason ? (
            <span className="ml-1 text-chatroom-status-error">— {row.reason}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Surface 5: the inline per-role apply outcome. */
export function PresetApplySummary({ summary, onDismiss }: PresetApplySummaryProps) {
  const view = describePresetApplySummary(summary);

  return (
    <div
      role={view.hasFailure ? 'alert' : 'status'}
      data-testid="preset-apply-summary"
      data-tone={view.hasFailure ? 'error' : 'success'}
      className={cn(
        'mx-3 my-2 border',
        view.hasFailure ? 'border-chatroom-status-error/40' : 'border-chatroom-border'
      )}
    >
      <SummaryHeader name={summary.name} onDismiss={onDismiss} />
      <p className="px-2 pt-1.5 text-[10px] leading-4 text-chatroom-text-secondary">
        {view.countsLine}
      </p>
      <SummaryRows rows={view.rows} />
    </div>
  );
}
