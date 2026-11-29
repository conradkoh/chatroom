'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { BreakoutAvailabilityNotice } from './BreakoutAvailabilityNotice';
import { TeamSelectorDropdown } from '../../../components/AgentPanel/TeamSelectorDropdown';
import {
  chatroomIndustrialButtonPrimaryClassName,
  chatroomIndustrialButtonSecondaryClassName,
} from '../../../components/shared/industrialDialogStyles';
import { useTeamConfigs, type TeamConfigEntry } from '../../../hooks/use-team-configs';
import { useBreakoutRoomActions } from '../hooks/useBreakoutRoomActions';
import {
  breakoutErrorCode,
  CHECKING_AVAILABILITY_REASON,
  createDisabledReason,
  createErrorCopy,
  type BreakoutAvailability,
} from '../lib/breakoutCopy';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

export interface CreateBreakoutRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The same availability the view renders; `undefined` while it loads. */
  availability: BreakoutAvailability | undefined;
  parentTeamId: string | undefined;
  parentTeamName: string;
  onCreated: (chatroomId: string) => void;
  onOpenWorkspaceSettings?: () => void;
}

/**
 * Create a breakout room under the parent. The mutation returns only the id: the room name
 * (including the auto-name) arrives on the reactive list row, so the caller owns the status line.
 */
export function CreateBreakoutRoomDialog({
  open,
  onOpenChange,
  parentChatroomId,
  availability,
  parentTeamId,
  parentTeamName,
  onCreated,
  onOpenWorkspaceSettings,
}: CreateBreakoutRoomDialogProps) {
  const { teams, defaultTeamId: fallbackTeamId } = useTeamConfigs();
  const { createRoom } = useBreakoutRoomActions();

  const [name, setName] = useState('');
  const [teamId, setTeamId] = useState<string | undefined>(parentTeamId ?? fallbackTeamId);
  const [clientRequestId, setClientRequestId] = useState(() => crypto.randomUUID());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const wasOpen = useRef(false);

  // One request id per open: a duplicate click maps to the same backend room.
  useEffect(() => {
    if (open && !wasOpen.current) {
      setName('');
      setTeamId(parentTeamId ?? fallbackTeamId);
      setClientRequestId(crypto.randomUUID());
      setSubmitError(null);
      setSubmitting(false);
    }
    wasOpen.current = open;
  }, [open, parentTeamId, fallbackTeamId]);

  const blockedReason =
    availability === undefined ? CHECKING_AVAILABILITY_REASON : createDisabledReason(availability);
  const canCreate = availability !== undefined && availability.canCreate && !submitting;
  const selectedTeam = teams.find((team) => team.id === teamId);
  const selectedTeamName = selectedTeam?.name ?? (parentTeamName || 'Select team');

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreate) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const trimmed = name.trim();
      const result = await createRoom({
        parentChatroomId,
        clientRequestId,
        ...(trimmed ? { name: trimmed } : {}),
        teamStructureId: teamId,
      });
      onOpenChange(false);
      onCreated(result.chatroomId);
    } catch (error) {
      setSubmitError(createErrorCopy(breakoutErrorCode(error)));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="create-breakout-room-dialog">
        <DialogHeader>
          <DialogTitle>New breakout room</DialogTitle>
          <DialogDescription>
            Runs in its own Docker container, with its own workspace copy, conversation and team.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <label
              htmlFor="breakout-room-name"
              className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted"
            >
              Name
            </label>
            <Input
              id="breakout-room-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Leave blank to auto-name"
              maxLength={100}
              disabled={submitting}
              aria-describedby="breakout-room-name-help"
            />
            <p id="breakout-room-name-help" className="text-[10px] text-chatroom-text-muted">
              Leave blank to auto-name
            </p>
          </div>

          <div className="space-y-1">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
              Team
            </span>
            <TeamSelectorDropdown
              teamName={selectedTeamName}
              teamId={teamId}
              defaultTeamId={parentTeamId ?? fallbackTeamId}
              teams={teams}
              onTeamChange={async (team: TeamConfigEntry) => {
                if (!submitting) setTeamId(team.id);
              }}
            />
            <p className="text-[10px] text-chatroom-text-muted">
              Defaults to the parent&apos;s team. Change it for this room only.
            </p>
          </div>

          <div className="space-y-1">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
              Machine
            </span>
            <p className="text-xs text-chatroom-text-primary">
              {availability?.machineName ?? 'This machine'} · parent&apos;s primary workspace
            </p>
            <p className="text-[10px] text-chatroom-text-muted">
              Rooms run on the machine of the parent&apos;s primary workspace.
            </p>
          </div>

          {availability?.claudeCredentialConfigured && availability.machineName ? (
            <p className="text-[10px] text-chatroom-text-muted">
              Claude token: stored on {availability.machineName}
            </p>
          ) : null}

          {availability ? (
            <BreakoutAvailabilityNotice
              availability={availability}
              variant="dialog"
              onOpenWorkspaceSettings={onOpenWorkspaceSettings}
            />
          ) : null}

          {submitError ? (
            <p
              role="alert"
              data-testid="create-breakout-room-error"
              className="text-xs text-chatroom-status-error"
            >
              {submitError}
            </p>
          ) : null}

          {blockedReason && !availability?.blockedReason ? (
            <p
              id="create-reason"
              role="status"
              data-testid="create-breakout-room-reason"
              className="text-xs text-chatroom-status-warning"
            >
              {blockedReason}
            </p>
          ) : null}

          <DialogFooter>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
              className={chatroomIndustrialButtonSecondaryClassName}
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="create-breakout-room-submit"
              disabled={!canCreate}
              aria-busy={submitting || undefined}
              className={`${chatroomIndustrialButtonPrimaryClassName} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {submitting ? 'Creating…' : 'Create room'}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
