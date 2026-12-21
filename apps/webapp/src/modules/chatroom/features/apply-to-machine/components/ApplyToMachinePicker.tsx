'use client';

import { Loader2, MonitorUp } from 'lucide-react';
import { useState, type RefObject } from 'react';

import {
  PickerOptionRow,
  PickerPanelHeader,
  ResponsivePickerShell,
  usePickerSearchState,
} from '../../../components/picker';
import { APPLY_TO_MACHINE_COPY, describeApplyToMachinePicker } from '../lib/applyToMachineCopy';
import type { ApplyToMachinePlan } from '../types/applyToMachine';

export interface ApplyToMachinePickerProps {
  plan: ApplyToMachinePlan | undefined;
  isLoading: boolean;
  /** Hard-disabled while the plan reports an unavailable reason or a query error. */
  unavailableReason: string | null;
  /** Hard-disabled: team switch busy. */
  disabled: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onOpenDialog: () => void;
}

/** Surface 1 and 2: the icon trigger and the one-option popover or drawer. */
// fallow-ignore-next-line complexity
export function ApplyToMachinePicker(props: ApplyToMachinePickerProps) {
  const [open, setOpen] = useState(false);
  const { handleOpenChange } = usePickerSearchState(setOpen);
  const view = describeApplyToMachinePicker(props.plan, props.isLoading);
  const hardDisabled = props.disabled || props.unavailableReason !== null;
  const triggerDisabled = hardDisabled || props.isLoading;

  return (
    <ResponsivePickerShell
      open={open}
      onOpenChange={handleOpenChange}
      title={APPLY_TO_MACHINE_COPY.pickerTitle}
      align="start"
      contentClassName="w-72"
      disabled={hardDisabled}
      trigger={
        <button
          ref={props.triggerRef}
          type="button"
          disabled={triggerDisabled}
          aria-busy={props.isLoading || undefined}
          aria-label={APPLY_TO_MACHINE_COPY.triggerLabel}
          title={APPLY_TO_MACHINE_COPY.triggerLabel}
          data-testid="apply-to-machine-trigger"
          className="h-[29px] w-[29px] shrink-0 flex items-center justify-center border border-chatroom-border bg-chatroom-bg-tertiary text-chatroom-text-muted transition-colors enabled:hover:border-chatroom-border-strong enabled:hover:text-chatroom-text-primary focus:outline-none focus:border-chatroom-accent disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {props.isLoading ? (
            <Loader2 size={12} aria-hidden className="animate-spin" />
          ) : (
            <MonitorUp size={12} aria-hidden />
          )}
        </button>
      }
    >
      <div className="flex flex-col">
        <PickerPanelHeader title={APPLY_TO_MACHINE_COPY.pickerTitle} />
        <PickerOptionRow
          multiline
          disabled={!view.optionEnabled}
          onSelect={() => {
            handleOpenChange(false);
            props.onOpenDialog();
          }}
        >
          <span data-testid="apply-to-machine-option" className="block">
            <span className="block text-[11px] font-bold uppercase tracking-wide text-chatroom-text-primary">
              {APPLY_TO_MACHINE_COPY.optionLabel}
            </span>
            <span className="mt-0.5 block text-[10px] leading-4 text-chatroom-text-secondary">
              {APPLY_TO_MACHINE_COPY.optionDescription}
            </span>
          </span>
        </PickerOptionRow>
        {view.statusLine ? (
          <p
            role="status"
            data-testid="apply-to-machine-status"
            className="border-t border-chatroom-border px-3 py-2 text-[10px] leading-4 text-chatroom-text-muted"
          >
            {view.statusLine}
          </p>
        ) : null}
        {view.showNoSavedSettingsNote ? (
          <p
            data-testid="apply-to-machine-no-settings-note"
            className="border-t border-chatroom-border px-3 py-2 text-[10px] leading-4 text-chatroom-status-warning"
          >
            {APPLY_TO_MACHINE_COPY.noSavedSettingsNote}
          </p>
        ) : null}
      </div>
    </ResponsivePickerShell>
  );
}
