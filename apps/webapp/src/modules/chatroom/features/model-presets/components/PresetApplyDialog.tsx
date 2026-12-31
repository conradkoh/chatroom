'use client';

import { Loader2 } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';

import { useAgentModelPresetApply } from '../hooks/useAgentModelPresetApply';
import type { AgentModelPresetTarget } from '../hooks/useAgentModelPresets';
import { describePresetPlanLead, describePresetPlanSlotStatus } from '../lib/presetCopy';
import type {
  AgentModelPresetPreviewSlot,
  AgentModelPresetSlotResult,
  AgentModelPresetSummary,
} from '../types/modelPresets';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { chatroomIndustrialButtonPrimaryClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

type Phase = 'idle' | 'stale' | 'failed';

export interface PresetApplyDialogProps {
  preset: AgentModelPresetSummary | null;
  target: AgentModelPresetTarget | null;
  /** The trigger to return focus to after close. */
  finalFocusRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Called with the completed result so the caller renders the inline summary. */
  onApplied: (name: string, slots: readonly AgentModelPresetSlotResult[]) => void;
}

function ModelText({
  entry,
  className,
}: {
  // The previous-slot shape: harness and model only, no role.
  entry: NonNullable<AgentModelPresetPreviewSlot['previous']>;
  className: string;
}) {
  return (
    <span className={cn('font-mono', className)}>
      {entry.agentHarness} · {entry.model}
    </span>
  );
}

const PLAN_TABLE_HEADERS = ['Agent', 'Current', 'New', 'Status'] as const;

// fallow-ignore-next-line complexity
function PresetApplySlotRow({ slot }: { slot: AgentModelPresetPreviewSlot }) {
  const status = describePresetPlanSlotStatus(slot);
  const current = slot.previous ?? (slot.kind === 'unchanged' ? slot.entry : null);
  const actionable = slot.kind === 'change' || slot.kind === 'configure';
  return (
    <tr
      data-testid="preset-apply-slot"
      data-kind={slot.kind}
      className="border-b border-chatroom-border last:border-b-0"
    >
      <td className="px-2 py-1.5 align-top font-bold uppercase tracking-wide text-chatroom-text-primary">
        {slot.role}
      </td>
      <td className="px-2 py-1.5 align-top">
        {current ? (
          <ModelText entry={current} className="text-chatroom-text-muted" />
        ) : (
          <span className="text-chatroom-text-muted">—</span>
        )}
      </td>
      <td className="px-2 py-1.5 align-top">
        <ModelText
          entry={slot.entry}
          className={actionable ? 'text-chatroom-text-primary' : 'text-chatroom-text-muted'}
        />
      </td>
      <td className="px-2 py-1.5 align-top">
        <span className={cn('font-semibold', status.className)}>{status.label}</span>
      </td>
    </tr>
  );
}

/** The reviewed apply: read-only plan, then one confirming mutation. */
// fallow-ignore-next-line complexity
export function PresetApplyDialog(props: PresetApplyDialogProps) {
  const { plan, unavailableMessage, isLoading, isApplying, apply } = useAgentModelPresetApply({
    target: props.preset ? props.target : null,
    presetId: props.preset?.presetId ?? null,
  });
  const [phase, setPhase] = useState<Phase>('idle');
  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const busy = isApplying;
  const canApply =
    plan !== null &&
    plan !== undefined &&
    plan.activeTeam !== null &&
    plan.preset !== null &&
    !plan.unavailable &&
    !isLoading &&
    !isApplying &&
    phase === 'idle';

  // fallow-ignore-next-line complexity
  const runApply = async () => {
    if (!plan || !plan.activeTeam || !plan.preset) return;
    setPhase('idle');
    setFailureMessage(null);
    try {
      const result = await apply({
        presetId: plan.preset.presetId,
        expectedTeam: plan.activeTeam,
        expectedPresetUpdatedAt: plan.preset.updatedAt,
      });
      if (result.outcome === 'complete') {
        props.onApplied(plan.preset.name, result.slots);
        props.onClose();
        return;
      }
      if (result.outcome === 'unavailable') {
        setPhase('failed');
        setFailureMessage(result.reason.message);
        return;
      }
      setPhase('stale');
    } catch {
      setPhase('failed');
      setFailureMessage('Could not apply the preset.');
    }
  };

  return (
    <AlertDialog
      open={props.preset !== null}
      onOpenChange={(next) => {
        if (!next && !busy) {
          setPhase('idle');
          setFailureMessage(null);
          props.onClose();
        }
      }}
    >
      <AlertDialogContent
        data-testid="preset-apply-dialog"
        className="flex h-[min(82dvh,36rem)] min-h-0 max-h-[calc(100dvh-2rem)] flex-col gap-4 overflow-hidden data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-2xl"
        initialFocus={cancelRef}
        finalFocus={props.finalFocusRef}
      >
        <AlertDialogHeader className="shrink-0">
          <AlertDialogTitle>Apply preset “{props.preset?.name}”?</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription
          className="min-h-0 flex-1 overflow-y-auto pr-1"
          tabIndex={0}
          render={<div className="space-y-3 text-left" />}
        >
          {isLoading ? (
            <p role="status" className="text-xs text-chatroom-text-muted">
              Checking agents...
            </p>
          ) : null}
          {phase === 'stale' ? (
            <p data-testid="preset-apply-stale">
              The team or preset changed while you were reviewing. Nothing was applied.
            </p>
          ) : null}
          {phase === 'failed' && failureMessage ? (
            <InlineFeedback
              data-testid="preset-apply-error"
              className="text-[11px]"
              feedback={{ id: 0, tone: 'error', message: failureMessage }}
            />
          ) : null}
          {unavailableMessage ? (
            <InlineFeedback
              data-testid="preset-apply-unavailable"
              className="text-[11px]"
              feedback={{ id: 0, tone: 'error', message: unavailableMessage }}
            />
          ) : null}
          {plan && plan.slots.length > 0 && phase === 'idle' && !isLoading ? (
            <>
              <p>{describePresetPlanLead(plan.slots)}</p>
              <div
                data-testid="preset-apply-slots"
                className="max-h-[32dvh] overflow-auto border border-chatroom-border bg-chatroom-bg-tertiary text-xs sm:max-h-[40dvh]"
              >
                <table className="w-full border-collapse">
                  <caption className="sr-only">Preset plan by agent role</caption>
                  <thead>
                    <tr className="border-b-2 border-chatroom-border">
                      {PLAN_TABLE_HEADERS.map((header) => (
                        <th
                          key={header}
                          scope="col"
                          className="sticky top-0 bg-chatroom-bg-tertiary px-2 py-1.5 text-left text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
                        >
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {plan.slots.map((slot) => (
                      <PresetApplySlotRow key={slot.role} slot={slot} />
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-chatroom-text-muted">
                Apply targets the active workspace. Only agents whose harness or model changes
                restart.
              </p>
            </>
          ) : null}
        </AlertDialogDescription>
        <AlertDialogFooter className="shrink-0">
          <AlertDialogCancel
            ref={cancelRef}
            disabled={busy}
            data-testid="preset-apply-cancel"
            className="w-full sm:w-auto"
          >
            Cancel
          </AlertDialogCancel>
          {phase === 'stale' ? (
            <Button
              type="button"
              onClick={() => setPhase('idle')}
              data-testid="preset-apply-recheck"
              className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
            >
              Recheck
            </Button>
          ) : phase === 'failed' ? (
            <Button
              type="button"
              onClick={runApply}
              data-testid="preset-apply-retry"
              className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
            >
              Retry
            </Button>
          ) : (
            <Button
              type="button"
              onClick={runApply}
              disabled={!canApply}
              aria-busy={isApplying}
              data-testid="preset-apply-confirm"
              className={cn('w-full sm:w-auto', chatroomIndustrialButtonPrimaryClassName)}
            >
              {isApplying ? (
                <>
                  <Loader2 size={14} aria-hidden className="animate-spin" />
                  Applying...
                </>
              ) : (
                'Apply preset'
              )}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
