import { Download, Pencil, Trash2, Upload, type LucideIcon } from 'lucide-react';

export interface MachineAction {
  /** Extend this union to add e.g. 'update-daemon' later. */
  id: 'rename' | 'export' | 'import' | 'delete';
  label: string;
  icon: LucideIcon;
  destructive?: boolean;
  /** Unavailable on this card: dimmed, non-activating, with its reason under the label. */
  disabled?: boolean;
  /** One line under a disabled label. */
  disabledReason?: string;
  onSelect(): void;
}

/** Per-card availability. A present reason disables that action; an absent one keeps it enabled. */
export type MachineActionAvailability = {
  disabled?: Partial<Record<MachineAction['id'], string>>;
};

/**
 * Ordered action list for a machine card. Destructive actions render after a separator.
 * Called with no availability, the output is the same four descriptors in the same order.
 */
export function buildMachineActions(
  handlers: {
    onRename(): void;
    onExport(): void;
    onImport(): void;
    onDelete(): void;
  },
  availability?: MachineActionAvailability
): MachineAction[] {
  const base: MachineAction[] = [
    { id: 'rename', label: 'Rename', icon: Pencil, onSelect: handlers.onRename },
    { id: 'export', label: 'Export chatrooms', icon: Download, onSelect: handlers.onExport },
    { id: 'import', label: 'Import chatrooms…', icon: Upload, onSelect: handlers.onImport },
    {
      id: 'delete',
      label: 'Delete machine…',
      icon: Trash2,
      destructive: true,
      onSelect: handlers.onDelete,
    },
  ];

  const reasons = availability?.disabled;
  if (!reasons) return base;

  return base.map((action) => {
    const reason = reasons[action.id];
    return reason ? { ...action, disabled: true, disabledReason: reason } : action;
  });
}
