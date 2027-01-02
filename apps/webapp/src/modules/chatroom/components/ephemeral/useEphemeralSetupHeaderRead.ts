'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { EphemeralSetupProgress } from '@workspace/backend/src/domain/usecase/ephemeral-start/setup-progress';
import { useSessionQuery } from 'convex-helpers/react/sessions';

/** The phases that show the setup header. */
export type EphemeralSetupHeaderPhase = 'preparing' | 'starting' | 'failed';

/** The one header data shape, derived from the chatroom-scoped read validator. */
export type EphemeralSetupHeaderRead = Omit<
  EphemeralSetupProgress,
  'archived' | 'completed' | 'phase'
> & {
  phase: EphemeralSetupHeaderPhase;
};

/** undefined: pending, header not rendered. null: header hidden. Shape: header visible. Throws: read error. */
export type EphemeralSetupHeaderReadResult = EphemeralSetupHeaderRead | null | undefined;

function isHeaderPhase(phase: EphemeralSetupProgress['phase']): phase is EphemeralSetupHeaderPhase {
  return phase === 'preparing' || phase === 'starting' || phase === 'failed';
}

/** Null when the header hides this read; otherwise the header's one data shape. */
function toHeaderRead(read: EphemeralSetupProgress): EphemeralSetupHeaderRead | null {
  if (read.completed || !isHeaderPhase(read.phase)) return null;
  return {
    phase: read.phase,
    steps: read.steps,
    errorCategory: read.errorCategory,
    errorMessage: read.errorMessage,
    failedStep: read.failedStep,
    credentialWarning: read.credentialWarning,
  };
}

export function useEphemeralSetupHeaderRead(
  chatroomId: Id<'chatroom_rooms'>
): EphemeralSetupHeaderReadResult {
  // Architect-owned chatroom-scoped read. This adapter is the one mapping point.
  const read = useSessionQuery(api.ephemeralStarts.getForChatroom, { chatroomId });
  if (read === undefined) return undefined;
  if (read === null) return null;
  return toHeaderRead(read);
}
