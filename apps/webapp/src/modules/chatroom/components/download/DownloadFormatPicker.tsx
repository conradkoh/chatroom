'use client';

import { Download } from 'lucide-react';

import { DOWNLOAD_FORMATS } from '../../lib/messageExport/downloadFormats';
import type { BusyDownloadFormat, DownloadFormat } from '../../lib/messageExport/downloadFormats';
import { PickerOptionRow, PickerScrollBody, ResponsivePickerShell } from '../picker';

export const DOWNLOAD_TRIGGER_CLASSES =
  'flex h-6 w-6 shrink-0 items-center justify-center text-chatroom-text-muted ' +
  'transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary';

export interface DownloadFormatPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Picker title, e.g. 'Download message' or 'Download document'. */
  title: string;
  /** Trigger tooltip and accessible name; equal to `title` in both hosts. */
  triggerLabel: string;
  triggerTestId?: string;
  triggerClassName?: string;
  /** The export row currently running. `null` when idle. */
  busyAction: BusyDownloadFormat | null;
  onSelect: (format: DownloadFormat) => void;
}

/**
 * The download menu shell both hosts share: one trigger, the drawer/popover split and the
 * three `DOWNLOAD_FORMATS` rows. It owns no export action and no feedback, so the handoff
 * and document hosts keep their own file names, payloads and failure placement.
 */
export function DownloadFormatPicker({
  open,
  onOpenChange,
  title,
  triggerLabel,
  triggerTestId,
  triggerClassName,
  busyAction,
  onSelect,
}: DownloadFormatPickerProps) {
  return (
    <ResponsivePickerShell
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      align="end"
      trigger={
        <button
          type="button"
          data-testid={triggerTestId}
          className={triggerClassName ?? DOWNLOAD_TRIGGER_CLASSES}
          title={triggerLabel}
          aria-label={triggerLabel}
        >
          <Download size={12} />
        </button>
      }
    >
      <PickerScrollBody>
        {DOWNLOAD_FORMATS.map((definition) => (
          <PickerOptionRow
            key={definition.format}
            selected={false}
            onSelect={() => onSelect(definition.format)}
            disabled={busyAction !== null}
          >
            <span>
              {busyAction === definition.format && definition.busyLabel
                ? definition.busyLabel
                : definition.label}
            </span>
          </PickerOptionRow>
        ))}
      </PickerScrollBody>
    </ResponsivePickerShell>
  );
}
