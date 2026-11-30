import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import {
  breakoutErrorCode,
  CHECKING_AVAILABILITY_REASON,
  createDisabledReason,
  createErrorCopy,
  providerCredentialLines,
  type BreakoutAvailability,
  type BreakoutCredentialLine,
  type BreakoutRoomSeed,
} from './breakoutCopy';
import type { TeamConfigEntry } from '../../../hooks/use-team-configs';

type CreateRoomFn = (args: {
  parentChatroomId: Id<'chatroom_rooms'>;
  clientRequestId: string;
  name?: string;
  teamStructureId?: string;
  backlogItemId?: Id<'chatroom_backlog'>;
}) => Promise<{ chatroomId: Id<'chatroom_rooms'> }>;

export interface CreateRoomRequest {
  parentChatroomId: Id<'chatroom_rooms'>;
  clientRequestId: string;
  name: string;
  teamId: string | undefined;
  backlogItemId: Id<'chatroom_backlog'> | undefined;
}

export type CreateRoomOutcome = { ok: true; chatroomId: string } | { ok: false; copy: string };

/** Whether the create/deploy submit may run: availability loaded, allowed, and not in flight. */
export function isCreateAllowed(
  availability: BreakoutAvailability | undefined,
  submitting: boolean
): boolean {
  if (submitting) return false;
  if (!availability) return false;
  return availability.canCreate;
}

/** The parent's team when set, otherwise the picker's fallback team. */
export function resolveDefaultTeamId(
  parentTeamId: string | undefined,
  fallbackTeamId: string
): string {
  return parentTeamId ?? fallbackTeamId;
}

/**
 * The dialog's one blocker line. `null` when the availability notice already states the
 * blocker, so the two never say the same thing twice.
 */
export function createReasonLine(availability: BreakoutAvailability | undefined): string | null {
  if (availability?.blockedReason) return null;
  if (!availability) return CHECKING_AVAILABILITY_REASON;
  return createDisabledReason(availability);
}

/** The selected team's display name, falling back to the parent's then a prompt. */
export function selectedTeamLabel(
  teams: readonly TeamConfigEntry[],
  teamId: string | undefined,
  parentTeamName: string
): string {
  const selected = teams.find((team) => team.id === teamId);
  if (selected) return selected.name;
  return parentTeamName || 'Select team';
}

/** The machine line: the availability's machine, or the generic label before it loads. */
export function machineLine(availability: BreakoutAvailability | undefined): string {
  return availability?.machineName ?? 'This machine';
}

/** The two seed values the dialog needs, read once from the optional seed prop. */
export function seedParts(seed: BreakoutRoomSeed | undefined): {
  backlogItemId: Id<'chatroom_backlog'> | undefined;
  title: string | undefined;
} {
  return { backlogItemId: seed?.backlogItemId, title: seed?.title };
}

/** `aria-busy` only while submitting (absent, not `false`, when idle). */
export function busyAttribute(submitting: boolean): true | undefined {
  return submitting || undefined;
}

/** Report the in-flight state to an optional host subscriber. */
export function reportSubmitting(
  report: ((submitting: boolean) => void) | undefined,
  submitting: boolean
): void {
  if (!report) return;
  report(submitting);
}

/**
 * The one create/deploy request. A refusal becomes copy instead of a throw, so the dialog can
 * stay open. The trimmed name and the seed id are omitted (not `undefined`) when absent.
 */
export async function requestCreateRoom(
  createRoom: CreateRoomFn,
  request: CreateRoomRequest
): Promise<CreateRoomOutcome> {
  const trimmed = request.name.trim();
  try {
    const result = await createRoom({
      parentChatroomId: request.parentChatroomId,
      clientRequestId: request.clientRequestId,
      ...(trimmed ? { name: trimmed } : {}),
      teamStructureId: request.teamId,
      ...(request.backlogItemId ? { backlogItemId: request.backlogItemId } : {}),
    });
    return { ok: true, chatroomId: result.chatroomId };
  } catch (error) {
    return { ok: false, copy: createErrorCopy(breakoutErrorCode(error)) };
  }
}

/** The stored-provider lines for the dialog; none until the availability has loaded. */
export function credentialLinesOf(
  availability: BreakoutAvailability | undefined
): BreakoutCredentialLine[] {
  return availability
    ? providerCredentialLines(availability.credentials, availability.machineName)
    : [];
}
