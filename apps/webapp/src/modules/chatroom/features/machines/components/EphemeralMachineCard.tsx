'use client';

import { useMemo, useState } from 'react';

import { buildMachineActions, type MachineAction } from './machineActions';
import { MachineActionsMenu } from './MachineActionsMenu';
import { MachineAliasField } from './MachineAliasField';
import { formatTimestampFull } from '../../../utils/chatroomTimestamp';
import type { MachineRowModel } from '../hooks/useMachineRows';
import { formatFleetState, formatRegisteredDate, formatSyncLine } from '../lib/machineDisplay';

/** Why each daemon-bound action does not apply to an ephemeral machine. */
const EPHEMERAL_DISABLED_REASONS = {
  export: 'Needs a machine daemon to read chatrooms',
  import: 'Needs a machine daemon to create chatrooms',
  delete: 'Delete it on the host: chatroom ephemeral machine delete',
} as const;

/** Type tag. The same box model as MachineHarnessChips, so the two never disagree. */
const TYPE_LABEL_CLASS =
  'shrink-0 border border-chatroom-border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-chatroom-text-secondary';

function EphemeralTypeLabel() {
  return (
    <span data-testid="machine-type-label" className={TYPE_LABEL_CLASS}>
      Ephemeral
    </span>
  );
}

/**
 * Fleet state, id, image and created date on one dot-separated meta line, then the
 * sync line on its own row. Renders nothing when the row carries no fleet projection.
 */
function EphemeralStatusLine({ row }: { row: MachineRowModel }) {
  const { machine } = row;
  const fleet = machine.fleet;
  if (!fleet) return null;

  const running = fleet.state === 'running';

  return (
    <>
      <div
        data-testid="machine-meta"
        className="flex flex-wrap gap-x-1 text-xs text-chatroom-text-muted"
      >
        <span
          data-testid="machine-status"
          className={running ? 'text-chatroom-status-success' : undefined}
        >
          {formatFleetState(fleet.state)}
        </span>
        <span aria-hidden>·</span>
        <span data-testid="machine-id" className="font-mono">
          {machine.machineId}
        </span>
        <span aria-hidden>·</span>
        <span data-testid="machine-image" className="min-w-0 break-words">
          {fleet.image}
        </span>
        <span aria-hidden>·</span>
        <span data-testid="machine-created">Created {formatRegisteredDate(fleet.createdAt)}</span>
      </div>
      <div
        data-testid="machine-sync-line"
        title={formatTimestampFull(fleet.syncedAt)}
        className="text-xs text-chatroom-text-muted"
      >
        {formatSyncLine(fleet.syncedAt, Date.now())}
      </div>
    </>
  );
}

/**
 * One ephemeral machine: type label, name, one fleet status, a sync line and the
 * action menu. No expander and no body, because the machine holds no daemon-fed data.
 * Every field comes from the registry row, so the card subscribes to nothing.
 */
export function EphemeralMachineCard({ row }: { row: MachineRowModel }) {
  const { machine } = row;
  const [renameSignal, setRenameSignal] = useState(0);

  const actions = useMemo<MachineAction[]>(
    () =>
      buildMachineActions(
        {
          onRename: () => setRenameSignal((n) => n + 1),
          onExport: () => {},
          onImport: () => {},
          onDelete: () => {},
        },
        { disabled: EPHEMERAL_DISABLED_REASONS }
      ),
    []
  );

  return (
    <li
      data-testid="machine-card"
      data-machine-id={machine.machineId}
      data-machine-type="ephemeral"
      className="border-2 border-chatroom-border bg-chatroom-bg-surface"
    >
      <div className="flex items-start gap-2 p-3 sm:gap-3 sm:p-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-2">
            <EphemeralTypeLabel />
            <MachineAliasField
              machineId={machine.machineId}
              alias={machine.alias}
              hostname={machine.hostname}
              startEditSignal={renameSignal}
            />
          </div>
          <EphemeralStatusLine row={row} />
        </div>
        <div className="flex shrink-0 items-start gap-1">
          <MachineActionsMenu actions={actions} />
        </div>
      </div>
    </li>
  );
}
