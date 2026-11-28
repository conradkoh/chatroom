/**
 * Breakout runtime errors.
 *
 * Codes match the backend vocabulary (`BREAKOUT_LIFECYCLE_ERROR_CODES` plus the refusal codes the
 * daemon raises locally). They are carried as data so command handlers can report them verbatim
 * into `chatroom_breakoutRooms.lifecycleError.code`.
 */

export type BreakoutLifecycleFailureCode =
  | 'BREAKOUT_SEED_FAILED'
  | 'BREAKOUT_IMAGE_UNAVAILABLE'
  | 'BREAKOUT_CONTAINER_START_FAILED'
  | 'BREAKOUT_CONTAINER_NAME_CONFLICT';

export type BreakoutRuntimeErrorCode =
  | BreakoutLifecycleFailureCode
  | 'BREAKOUT_ROOM_RETIRED'
  | 'BREAKOUT_CLAUDE_CREDENTIAL_MISSING'
  | 'BREAKOUT_HARNESS_UNSUPPORTED'
  | 'BREAKOUT_DOCKER_NOT_READY'
  | 'BREAKOUT_RUNNING_CAP_REACHED';

export class BreakoutRuntimeError extends Error {
  constructor(
    readonly code: BreakoutRuntimeErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'BreakoutRuntimeError';
  }
}

/** Narrows an unknown throwable to its breakout code, or a safe default. */
export function breakoutErrorCode(
  error: unknown,
  fallback: BreakoutRuntimeErrorCode
): BreakoutRuntimeErrorCode {
  return error instanceof BreakoutRuntimeError ? error.code : fallback;
}
