'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type {
  EphemeralCredentialWarning,
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start';
import { initialSteps } from '@workspace/backend/src/domain/entities/ephemeral-start';
import type { EphemeralStartRecord } from '@workspace/backend/src/domain/usecase/ephemeral-start/request';
import { useSessionQuery } from 'convex-helpers/react/sessions';

/** The one header data shape. */
export interface EphemeralSetupHeaderRead {
  phase: 'preparing' | 'starting' | 'failed';
  steps: EphemeralStartRecord['steps'];
  errorCategory?: EphemeralStartError;
  errorMessage?: string;
  failedStep?: EphemeralStartStepId;
  credentialWarning?: EphemeralCredentialWarning;
}

/** undefined: loading. null: header hidden. Shape: header visible. Throws: read error. */
export type EphemeralSetupHeaderReadResult = EphemeralSetupHeaderRead | null | undefined;

// fallow-ignore-next-line complexity
export function useEphemeralSetupHeaderRead(
  chatroomId: Id<'chatroom_rooms'>
): EphemeralSetupHeaderReadResult {
  // Architect-owned chatroom-scoped read. This adapter is the one mapping point.
  const read = useSessionQuery(api.ephemeralStarts.getForChatroom, { chatroomId });
  if (read === undefined) return undefined;
  if (read === null) return null;
  if (read.archived) return null;
  if (read.phase === 'ready' || read.phase === 'deleting' || read.phase === 'delete-failed') {
    return null;
  }
  return {
    phase: read.phase,
    steps: read.steps ?? initialSteps(),
    ...(read.errorCategory === undefined ? {} : { errorCategory: read.errorCategory }),
    ...(read.errorMessage === undefined ? {} : { errorMessage: read.errorMessage }),
    ...(read.failedStep === undefined ? {} : { failedStep: read.failedStep }),
    ...(read.credentialWarning === undefined ? {} : { credentialWarning: read.credentialWarning }),
  };
}
