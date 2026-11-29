'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { CreateBreakoutRoomFields } from './CreateBreakoutRoomFields';
import {
  BreakoutAvailabilitySection,
  BreakoutCreateReasonSection,
  BreakoutCredentialSection,
  BreakoutSeedSection,
  BreakoutSubmitErrorSection,
} from './CreateBreakoutRoomSections';
import {
  chatroomIndustrialButtonPrimaryClassName,
  chatroomIndustrialButtonSecondaryClassName,
} from '../../../components/shared/industrialDialogStyles';
import { useTeamConfigs, type TeamConfigEntry } from '../../../hooks/use-team-configs';
import { useBreakoutRoomActions } from '../hooks/useBreakoutRoomActions';
import type { BreakoutAvailability, BreakoutRoomSeed } from '../lib/breakoutCopy';
import {
  busyAttribute,
  createReasonLine,
  credentialMachine,
  isCreateAllowed,
  machineLine,
  reportSubmitting,
  requestCreateRoom,
  resolveDefaultTeamId,
  seedParts,
  selectedTeamLabel,
} from '../lib/createRoomDialog';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export interface CreateBreakoutRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parentChatroomId: Id<'chatroom_rooms'>;
  /** The same availability the view renders; `undefined` while it loads. */
  availability: BreakoutAvailability | undefined;
  parentTeamId: string | undefined;
  parentTeamName: string;
  /** Deploy: seed the room from this parent backlog item. Absent for a plain create. */
  seed?: BreakoutRoomSeed;
  /** Deploy: reports the in-flight state so the host can guard its Escape layer. */
  onSubmittingChange?: (submitting: boolean) => void;
  onCreated: (chatroomId: string) => void;
  onOpenWorkspaceSettings?: () => void;
}

/** Copy for the two modes of this dialog: a plain create and a backlog deploy. */
const DIALOG_COPY = {
  plain: {
    title: 'New breakout room',
    description:
      'Runs in its own Docker container, with its own workspace copy, conversation and team.',
    submitIdle: 'Create room',
    submitBusy: 'Creating…',
  },
  deploy: {
    title: 'Deploy to a breakout room',
    description:
      "Creates a room and sends this item's content as its first message. The item stays in the backlog, marked In breakout.",
    submitIdle: 'Deploy room',
    submitBusy: 'Deploying…',
  },
} as const;

/**
 * Create a breakout room under the parent. The mutation returns only the id: the room name
 * (including the auto-name) arrives on the reactive list row, so the caller owns the status line.
 *
 * With `seed`, the same dialog deploys a backlog item: the item becomes the room's first message
 * and the server claims the item. Light dismiss is ignored while a create is in flight.
 *
 * The form body lives in `CreateBreakoutRoomFields` / `CreateBreakoutRoomSections`; this component
 * owns only state, the submit lifecycle and the dialog shell.
 */
export function CreateBreakoutRoomDialog({
  open,
  onOpenChange,
  parentChatroomId,
  availability,
  parentTeamId,
  parentTeamName,
  seed,
  onSubmittingChange,
  onCreated,
  onOpenWorkspaceSettings,
}: CreateBreakoutRoomDialogProps) {
  const { teams, defaultTeamId: fallbackTeamId } = useTeamConfigs();
  const { createRoom } = useBreakoutRoomActions();

  const [name, setName] = useState('');
  // Only the user's pick is state. The effective team derives from the props on every render, so a
  // parent team that resolves after this dialog mounts still applies.
  const [pickedTeamId, setPickedTeamId] = useState<string | undefined>(undefined);
  const [clientRequestId, setClientRequestId] = useState(() => crypto.randomUUID());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const wasOpen = useRef(false);
  const { backlogItemId: seedBacklogItemId, title: seedTitle } = seedParts(seed);
  const copy = seed ? DIALOG_COPY.deploy : DIALOG_COPY.plain;

  const resetForm = useCallback(() => {
    setName(seedTitle ?? '');
    setPickedTeamId(undefined);
    setClientRequestId(crypto.randomUUID());
    setSubmitError(null);
    setSubmitting(false);
  }, [seedTitle]);

  // One request id per open: a duplicate click maps to the same backend room.
  useEffect(() => {
    if (open && !wasOpen.current) resetForm();
    wasOpen.current = open;
  }, [open, resetForm]);

  // Light dismiss (Escape / backdrop / X) cannot cancel a create that is already in flight.
  const handleLightDismiss = (nextOpen: boolean) => {
    if (!nextOpen && submitting) return;
    onOpenChange(nextOpen);
  };

  // The parent's team can resolve after this dialog mounts. A manual pick wins; otherwise the
  // effective team follows the props on every render.
  const defaultTeamId = resolveDefaultTeamId(parentTeamId, fallbackTeamId);
  const teamId = pickedTeamId ?? defaultTeamId;

  const canCreate = isCreateAllowed(availability, submitting);
  const reasonLine = createReasonLine(availability);
  const teamLabel = selectedTeamLabel(teams, teamId, parentTeamName);

  const handleTeamChange = (team: TeamConfigEntry) => {
    if (!submitting) setPickedTeamId(team.id);
  };

  const submitForm = async () => {
    setSubmitting(true);
    reportSubmitting(onSubmittingChange, true);
    setSubmitError(null);
    const result = await requestCreateRoom(createRoom, {
      parentChatroomId,
      clientRequestId,
      name,
      teamId,
      backlogItemId: seedBacklogItemId,
    });
    if (!result.ok) {
      setSubmitError(result.copy);
      setSubmitting(false);
      reportSubmitting(onSubmittingChange, false);
      return;
    }
    // Report idle before the host can close/unmount this dialog (the host guards its Escape layer).
    setSubmitting(false);
    reportSubmitting(onSubmittingChange, false);
    onOpenChange(false); // raw prop on purpose: the guarded handler would block the success close
    onCreated(result.chatroomId);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreate) return;
    void submitForm();
  };

  return (
    <Dialog open={open} onOpenChange={handleLightDismiss}>
      <DialogContent data-testid="create-breakout-room-dialog" showCloseButton={!submitting}>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={handleSubmit}>
          <BreakoutSeedSection title={seedTitle} />
          <CreateBreakoutRoomFields
            name={name}
            onNameChange={setName}
            submitting={submitting}
            teamName={teamLabel}
            teamId={teamId}
            defaultTeamId={defaultTeamId}
            teams={teams}
            onTeamChange={handleTeamChange}
            machineName={machineLine(availability)}
          />
          <BreakoutCredentialSection machineName={credentialMachine(availability)} />
          <BreakoutAvailabilitySection
            availability={availability}
            onOpenWorkspaceSettings={onOpenWorkspaceSettings}
          />
          <BreakoutSubmitErrorSection message={submitError} />
          <BreakoutCreateReasonSection reason={reasonLine} />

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
              aria-busy={busyAttribute(submitting)}
              className={`${chatroomIndustrialButtonPrimaryClassName} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              {submitting ? copy.submitBusy : copy.submitIdle}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
