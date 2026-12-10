import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type {
  EphemeralSetupPhase,
  ChatroomType,
} from '@workspace/backend/src/domain/entities/chatroom';
import type {
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start';

/** One ephemeral child as `listEphemeralChildren` returns it. */
export interface EphemeralChild {
  chatroomId: Id<'chatroom_rooms'>;
  name?: string;
  type: ChatroomType;
  phase: EphemeralSetupPhase;
  machineId?: string;
  errorCategory?: EphemeralStartError;
  failedStep?: EphemeralStartStepId;
  deleteError?: string;
  missingParent: boolean;
  createdAt: number;
}

/** Why the palette row is unavailable. */
export type EphemeralEligibilityReason =
  | 'not-main'
  | 'workspace-missing'
  | 'host-offline'
  | 'host-unbound'
  | 'docker-unknown'
  | 'docker-unavailable';

/** The eligibility answer the palette row reads. */
export interface EphemeralEligibility {
  eligible: boolean;
  reason?: EphemeralEligibilityReason;
  parentChatroomId: Id<'chatroom_rooms'>;
  targetHostId?: string;
  sourceMachineId?: string;
  sourceWorkingDir?: string;
}
