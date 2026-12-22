'use client';

import { MonitorUp } from 'lucide-react';
import { useState, type RefObject } from 'react';

import {
  PickerOptionRow,
  PickerPanelHeader,
  ResponsivePickerShell,
} from '../../../components/picker';
import { APPLY_TO_MACHINE_COPY } from '../lib/applyToMachineCopy';

export interface ApplyToMachinePickerProps {
  disabled: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onOpenDialog: () => void;
}

/** Surface 1 and 2: the icon trigger and the one-option popover or drawer. */
export function ApplyToMachinePicker(props: ApplyToMachinePickerProps) {
  const [open, setOpen] = useState(false);

  return (
    <ResponsivePickerShell
      open={open}
      onOpenChange={setOpen}
      title={APPLY_TO_MACHINE_COPY.pickerTitle}
      align="start"
      contentClassName="w-72"
      disabled={props.disabled}
      trigger={
        <button
          ref={props.triggerRef}
          type="button"
          disabled={props.disabled}
          aria-label={APPLY_TO_MACHINE_COPY.triggerLabel}
          title={APPLY_TO_MACHINE_COPY.triggerLabel}
          data-testid="apply-to-machine-trigger"
          className="h-[29px] w-[29px] shrink-0 flex items-center justify-center border border-chatroom-border bg-chatroom-bg-tertiary text-chatroom-text-muted transition-colors enabled:hover:border-chatroom-border-strong enabled:hover:text-chatroom-text-primary focus:outline-none focus:border-chatroom-accent disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <MonitorUp size={12} aria-hidden />
        </button>
      }
    >
      <div className="flex flex-col">
        <PickerPanelHeader title={APPLY_TO_MACHINE_COPY.pickerTitle} />
        <PickerOptionRow
          multiline
          onSelect={() => {
            setOpen(false);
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
      </div>
    </ResponsivePickerShell>
  );
}
