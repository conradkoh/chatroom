/**
 * `task_complete` action — completes one task in the daemon task store.
 *
 * Convex routes a force-complete for a placed role to the owning daemon
 * instead of writing task status. The daemon completes the task locally and
 * publishes one `completed` projection fact with `completedAt`.
 */
import { formatTimestamp } from '../../../utils/format-timestamp.js';

/** Task-service surface the completion action uses. */
export interface CompleteTaskCommandDeps {
  /** Completes one task in the durable store; false when no local row matches. */
  readonly completeTask: (args: { chatroomId: string; role: string; taskId: string }) => boolean;
  readonly log?: ((message: string) => void) | undefined;
}

/** Fields one `task_complete` action carries. */
export interface CompleteTaskCommandEvent {
  chatroomId: string;
  role: string;
  taskId: string;
}

export function completeTaskCommand(
  deps: CompleteTaskCommandDeps,
  event: CompleteTaskCommandEvent
): void {
  const completed = deps.completeTask({
    chatroomId: event.chatroomId,
    role: event.role,
    taskId: event.taskId,
  });
  const log = deps.log ?? console.log;
  log(
    `[${formatTimestamp()}] task_complete chatroom=${event.chatroomId} role=${event.role} task=${event.taskId} completed=${completed}`
  );
}
