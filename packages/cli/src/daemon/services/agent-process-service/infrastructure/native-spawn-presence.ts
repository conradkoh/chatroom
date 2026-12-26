import { NATIVE_WAITING_ACTION } from '@workspace/backend/src/domain/entities/participant.js';
import { Cause, Data, Effect } from 'effect';

import type { BackendOps } from '../../../../infrastructure/deps/index.js';
import {
  buildActivityLifecycleFact,
  type AgentLifecycleFact,
} from '../../../domain/entities/agent-lifecycle-fact.js';
import { isTeamAgentRole } from '../../../domain/entities/execution-kind.js';
import type { HarnessActivityEmitter } from '../../../infrastructure/local/harness/harness-activity-emitter.js';
import type { SpawnResult } from '../../../infrastructure/local/harness/services/remote-agent-service.js';

// fallow-ignore-next-line unused-export
export const NATIVE_TOKEN_ACTIVITY_THROTTLE_MS = 30_000;

/** The lifecycle outbox is required to durably record the waiting projection. */
class LifecycleOutboxMissingError extends Data.TaggedError('LifecycleOutboxMissingError')<{
  readonly message: string;
}> {}

/** Enqueueing the waiting lifecycle fact rejected. */
class WaitingFactEnqueueError extends Data.TaggedError('WaitingFactEnqueueError')<{
  readonly cause: unknown;
}> {}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function waitingFailureError(error: unknown): Error {
  if (error instanceof LifecycleOutboxMissingError) return new Error(error.message);
  return toError(error instanceof WaitingFactEnqueueError ? error.cause : error);
}

export interface NativeSpawnPresenceContext {
  backend: BackendOps;
  sessionId: string;
  chatroomId: string;
  role: string;
  lifecycleOutbox?: { enqueue: (fact: AgentLifecycleFact) => Promise<unknown> } | undefined;
}

export interface WireTokenActivityReportingOpts {
  chatroomId: string;
  role: string;
  spawnResult: Pick<SpawnResult, 'onOutput'>;
  /** Defaults to Date.now — APM passes clock.now for testability */
  now?: (() => number) | undefined;
  throttleMs?: number | undefined;
  /** Optional typed activity emitter. When present, uses one unthrottled subscription instead of raw onOutput. */
  activityEmitter?: HarnessActivityEmitter | undefined;
  /**
   * Daemon-local turn-progress notification (agent process service → task
   * service). Without it, progress is observed but not reported.
   */
  onTurnProgress?:
    ((event: { chatroomId: string; role: string; isFirstForTurn: boolean }) => void) | undefined;
}

/**
 * After native harness spawn: durably enqueue the waiting projection.
 * Returns true after local persistence; backend delivery proceeds independently.
 */
export async function emitNativeWaitingAfterSpawn(
  ctx: NativeSpawnPresenceContext,
  opts?: { onError?: ((err: Error) => void) | undefined }
): Promise<boolean> {
  if (!isTeamAgentRole(ctx.role)) return false;
  return Effect.runPromise(
    Effect.gen(function* () {
      const outbox = ctx.lifecycleOutbox;
      if (!outbox) {
        return yield* Effect.fail(
          new LifecycleOutboxMissingError({ message: 'lifecycle outbox missing' })
        );
      }
      yield* Effect.tryPromise({
        try: () =>
          outbox.enqueue(
            buildActivityLifecycleFact({
              chatroomId: ctx.chatroomId,
              role: ctx.role,
              action: NATIVE_WAITING_ACTION,
            })
          ),
        catch: (cause) => new WaitingFactEnqueueError({ cause }),
      });
      return true;
    }).pipe(
      Effect.catchCause((cause) => {
        const error = waitingFailureError(Cause.squash(cause));
        return Effect.sync(() => {
          opts?.onError?.(error);
          return false;
        });
      })
    )
  );
}

/**
 * Wire harness output to turn-progress notifications.
 * When activityEmitter is present, reports first typed progress per turn and
 * forwards ongoing progress throttled (default 30s); otherwise reports raw
 * output throttled (default 30s). The notification is a daemon-local callback
 * — the task service decides what it means; the backend is never written from
 * here.
 */
function fireTokenActivity(
  onTurnProgress: (event: { chatroomId: string; role: string; isFirstForTurn: boolean }) => void,
  chatroomId: string,
  role: string,
  now: () => number,
  lastReportedTokenAt: { value: number },
  throttleMs: number
): void {
  const t = now();
  if (lastReportedTokenAt.value === 0 || t - lastReportedTokenAt.value >= throttleMs) {
    const isFirstForTurn = lastReportedTokenAt.value === 0;
    lastReportedTokenAt.value = t;
    onTurnProgress({ chatroomId, role, isFirstForTurn });
  }
}

// fallow-ignore-next-line complexity
export function wireTokenActivityReporting(opts: WireTokenActivityReportingOpts): void {
  if (!isTeamAgentRole(opts.role)) return;
  const onTurnProgress = opts.onTurnProgress;
  if (!onTurnProgress) return;

  const now = opts.now ?? (() => Date.now());
  const throttleMs = opts.throttleMs ?? NATIVE_TOKEN_ACTIVITY_THROTTLE_MS;

  if (opts.activityEmitter) {
    let lastReportedAt = 0;
    opts.activityEmitter.onActivity((signal) => {
      if (signal.kind !== 'progress') return;
      const t = now();
      if (signal.isFirstForTurn) {
        lastReportedAt = t;
        onTurnProgress({ chatroomId: opts.chatroomId, role: opts.role, isFirstForTurn: true });
        return;
      }
      if (t - lastReportedAt >= throttleMs) {
        lastReportedAt = t;
        onTurnProgress({ chatroomId: opts.chatroomId, role: opts.role, isFirstForTurn: false });
      }
    });
    return;
  }

  const lastReportedTokenAt = { value: 0 };
  const register = opts.spawnResult.onOutput;
  if (!register) return;

  register(() => {
    fireTokenActivity(
      onTurnProgress,
      opts.chatroomId,
      opts.role,
      now,
      lastReportedTokenAt,
      throttleMs
    );
  });
}

/** @deprecated Use wireTokenActivityReporting. */
// fallow-ignore-next-line unused-export
export const wireThrottledTokenActivityOnOutput = wireTokenActivityReporting;
