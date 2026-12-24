/**
 * `task_complete` action — completes one task in the daemon task store.
 *
 * Convex routes a force-complete for a placed role to the owning daemon
 * instead of writing task status. The daemon completes the task locally and
 * publishes one `completed` projection fact with `completedAt`. When the local
 * store cannot complete the row, the daemon reconciles its task mirror from the
 * authoritative snapshot and retries once.
 */
import { formatTimestamp } from '../../../utils/format-timestamp.js';

/** Task-service surface the completion action uses. */
export interface CompleteTaskCommandDeps {
  /** Completes one task in the durable store; false when the local store cannot complete it. */
  readonly completeTask: (args: { chatroomId: string; role: string; taskId: string }) => boolean;
  /**
   * Reconciles the durable task mirror from the authoritative backend snapshot.
   * Resolves after the pass settles; a fetch failure is logged and swallowed.
   */
  readonly reconcileTasksFromBackend: () => Promise<void>;
  readonly log?: ((message: string) => void) | undefined;
}

/** Fields one `task_complete` action carries. */
export interface CompleteTaskCommandEvent {
  chatroomId: string;
  role: string;
  taskId: string;
}

/**
 * Completes the task locally, or reconciles the local mirror and retries once.
 * A row still incomplete after the retry is absent, terminal, or routed to
 * another machine. The command returns without throwing so the stream cursor
 * advances.
 */
export async function completeTaskCommand(
  deps: CompleteTaskCommandDeps,
  event: CompleteTaskCommandEvent
): Promise<void> {
  const args = { chatroomId: event.chatroomId, role: event.role, taskId: event.taskId };
  let completed = deps.completeTask(args);
  let reconciled = false;
  if (!completed) {
    reconciled = true;
    await deps.reconcileTasksFromBackend();
    completed = deps.completeTask(args);
  }
  const log = deps.log ?? console.log;
  log(
    `[${formatTimestamp()}] task_complete chatroom=${event.chatroomId} role=${event.role} task=${event.taskId} completed=${completed}${reconciled ? ' reconciled=true' : ''}`
  );
}
