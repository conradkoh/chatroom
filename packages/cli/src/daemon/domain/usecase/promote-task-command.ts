/**
 * `task_promote` action — requests one queue promotion in the daemon task store.
 *
 * Convex routes the webapp manual promote through the action stream. The daemon
 * owns the promotion decision: it requests promotion only when its durable task
 * store holds no active task in the room, then calls the ingress promote
 * mutation.
 */
import { formatTimestamp } from '../../../utils/format-timestamp.js';

/** Outcome of one daemon-side promotion request. */
export interface PromotionRequestOutcome {
  readonly requested: boolean;
  readonly promoted?: boolean | undefined;
  readonly reason?: string | undefined;
}

/** Task-service surface the promotion action uses. */
export interface TaskPromoteCommandDeps {
  /** Requests one promotion; resolves after the ingress mutation returns. */
  requestPromotion: (args: { chatroomId: string }) => Promise<PromotionRequestOutcome>;
  readonly log?: ((message: string) => void) | undefined;
}

/** Fields one `task_promote` action carries. */
export interface TaskPromoteCommandEvent {
  chatroomId: string;
}

export async function promoteTaskCommand(
  deps: TaskPromoteCommandDeps,
  event: TaskPromoteCommandEvent
): Promise<void> {
  const outcome = await deps.requestPromotion({ chatroomId: event.chatroomId });
  const log = deps.log ?? console.log;
  log(
    `[${formatTimestamp()}] task_promote chatroom=${event.chatroomId} requested=${outcome.requested} promoted=${outcome.promoted === true} reason=${outcome.reason ?? 'none'}`
  );
}
