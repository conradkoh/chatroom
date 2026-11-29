'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { GitFork, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { BreakoutAvailabilityNotice } from './BreakoutAvailabilityNotice';
import { BreakoutRetiredSection } from './BreakoutRetiredSection';
import { BreakoutRoomList } from './BreakoutRoomList';
import { BreakoutRoomsEmptyState } from './BreakoutRoomsEmptyState';
import { BreakoutRoomsLoadError } from './BreakoutRoomsLoadError';
import { BreakoutRoomsLoadingState } from './BreakoutRoomsLoadingState';
import { CreateBreakoutRoomDialog } from './CreateBreakoutRoomDialog';
import { RetireBreakoutRoomDialog } from './RetireBreakoutRoomDialog';
import { ErrorBoundary } from '../../../components/ErrorBoundary';
import { chatroomIndustrialButtonPrimaryClassName } from '../../../components/shared/industrialDialogStyles';
import { useChatroomTeam } from '../../../hooks/useChatroomTeam';
import { useBreakoutRoomActions } from '../hooks/useBreakoutRoomActions';
import { useBreakoutAvailability, useBreakoutRooms } from '../hooks/useBreakoutRooms';
import {
  breakoutErrorCode,
  CHECKING_AVAILABILITY_REASON,
  createDisabledReason,
  restartErrorCopy,
  type BreakoutRoomRow,
} from '../lib/breakoutCopy';

export interface BreakoutRoomsViewProps {
  parentChatroomId: Id<'chatroom_rooms'>;
  /** Set when the dashboard is a room view; that row is highlighted. UI-3 passes it. */
  currentRoomId?: string;
  onOpenRoom: (chatroomId: string) => void;
  onOpenWorkspaceSettings?: () => void;
}

/**
 * The parent's breakout rooms, rendered in place of the workspace area. The boundary wraps a
 * child that calls the queries: a hook error thrown here would not be caught by a boundary
 * rendered below it (same shape as `MachinesPage`).
 */
export function BreakoutRoomsView(props: BreakoutRoomsViewProps) {
  return (
    <ErrorBoundary fallback={<BreakoutRoomsLoadError />} resetKey={props.parentChatroomId}>
      <BreakoutRoomsViewContent {...props} />
    </ErrorBoundary>
  );
}

function BreakoutRoomsHeader({
  count,
  newDisabledReason,
  onCreate,
}: {
  count: number | undefined;
  newDisabledReason: string | null;
  onCreate: () => void;
}) {
  return (
    <header className="flex flex-wrap items-center gap-2 border-b-2 border-chatroom-border px-3 py-2">
      <h2
        id="breakout-rooms-heading"
        className="flex min-w-0 items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-chatroom-text-muted"
      >
        <GitFork size={14} aria-hidden />
        <span className="truncate">
          Breakout Rooms
          {count !== undefined && count > 0 ? ` · ${count} ${count === 1 ? 'room' : 'rooms'}` : ''}
        </span>
      </h2>
      <div className="flex-1" />
      <button
        type="button"
        data-testid="breakout-rooms-new"
        onClick={onCreate}
        disabled={newDisabledReason !== null}
        title={newDisabledReason ?? 'New breakout room'}
        className={`${chatroomIndustrialButtonPrimaryClassName} gap-1 disabled:cursor-not-allowed disabled:opacity-50`}
      >
        <Plus size={14} aria-hidden />
        <span className="hidden sm:inline">New breakout room</span>
        <span className="sm:hidden">New</span>
      </button>
    </header>
  );
}

function BreakoutRoomsViewContent({
  parentChatroomId,
  currentRoomId,
  onOpenRoom,
  onOpenWorkspaceSettings,
}: BreakoutRoomsViewProps) {
  const rooms = useBreakoutRooms(parentChatroomId);
  const availability = useBreakoutAvailability(parentChatroomId);
  const parentTeam = useChatroomTeam(parentChatroomId);
  const actions = useBreakoutRoomActions();

  const [createOpen, setCreateOpen] = useState(false);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [createdRoomId, setCreatedRoomId] = useState<string | null>(null);
  const [restartError, setRestartError] = useState<string | null>(null);
  const [retireTarget, setRetireTarget] = useState<BreakoutRoomRow | null>(null);

  // The create mutation returns only the id; the reactive row supplies the auto-name.
  useEffect(() => {
    if (!createdRoomId || !rooms) return;
    const created = rooms.find((room) => room.chatroomId === createdRoomId);
    if (!created) return;
    setStatusLine(`${created.name} is starting.`);
    setCreatedRoomId(null);
  }, [createdRoomId, rooms]);

  const availabilityReason =
    availability === undefined ? CHECKING_AVAILABILITY_REASON : createDisabledReason(availability);

  const handleRestart = useCallback(
    async (chatroomId: string) => {
      setRestartError(null);
      try {
        await actions.restartRoom(chatroomId as Id<'chatroom_rooms'>);
      } catch (error) {
        setRestartError(restartErrorCopy(breakoutErrorCode(error)));
      }
    },
    [actions]
  );

  return (
    <section
      data-slot="breakout-rooms-view"
      data-testid="breakout-rooms-view"
      aria-labelledby="breakout-rooms-heading"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <BreakoutRoomsHeader
        count={rooms?.length}
        newDisabledReason={availabilityReason}
        onCreate={() => setCreateOpen(true)}
      />

      {statusLine ? (
        <p
          role="status"
          aria-live="polite"
          data-testid="breakout-rooms-status"
          className="px-3 pt-2 text-xs text-chatroom-text-secondary"
        >
          {statusLine}
        </p>
      ) : null}

      {restartError ? (
        <p
          role="alert"
          data-testid="breakout-restart-error"
          className="px-3 pt-2 text-xs text-chatroom-status-error"
        >
          {restartError}
        </p>
      ) : null}

      {availability ? (
        <BreakoutAvailabilityNotice
          availability={availability}
          variant="list"
          onOpenWorkspaceSettings={onOpenWorkspaceSettings}
        />
      ) : null}

      {rooms === undefined ? (
        <BreakoutRoomsLoadingState />
      ) : rooms.length === 0 ? (
        <BreakoutRoomsEmptyState
          onCreate={() => setCreateOpen(true)}
          disabled={availabilityReason !== null}
        />
      ) : (
        <BreakoutRoomList
          rooms={rooms}
          currentRoomId={currentRoomId}
          restartDisabledReason={availabilityReason}
          onOpenRoom={onOpenRoom}
          onRestart={handleRestart}
          onRetire={setRetireTarget}
        />
      )}

      {rooms === undefined ? null : (
        <BreakoutRetiredSection parentChatroomId={parentChatroomId} onOpenRoom={onOpenRoom} />
      )}

      <CreateBreakoutRoomDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        parentChatroomId={parentChatroomId}
        availability={availability}
        parentTeamId={parentTeam.teamId}
        parentTeamName={parentTeam.teamName ?? ''}
        onOpenWorkspaceSettings={onOpenWorkspaceSettings}
        onCreated={setCreatedRoomId}
      />

      <RetireBreakoutRoomDialog
        open={retireTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRetireTarget(null);
        }}
        room={
          retireTarget ? { chatroomId: retireTarget.chatroomId, name: retireTarget.name } : null
        }
        onRetired={() => setRetireTarget(null)}
      />
    </section>
  );
}
