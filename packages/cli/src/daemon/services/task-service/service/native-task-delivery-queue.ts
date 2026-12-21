import { ROLE_DELIVERY_DRAIN_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';

import type { AssignedTaskWithContent } from '../../../domain/entities/assigned-task.js';
import type { AgentConfigEntry } from '../../chatroom-workspace-configuration-service/index.js';

export type NativeTaskDeliveryQueueEntry = {
  readonly task: AssignedTaskWithContent;
  readonly harnessSessionId: string | undefined;
  readonly onTaskDelivered:
    | ((args: {
        chatroomId: string;
        role: string;
        taskId: string;
        harnessSessionId: string;
      }) => void)
    | undefined;
  readonly isCurrent?: (() => boolean) | undefined;
  readonly agentConfigOverride?: AgentConfigEntry | undefined;
};

type Sender = (entry: NativeTaskDeliveryQueueEntry) => Promise<void>;

const roleKey = (chatroomId: string, role: string): string => `${chatroomId}:${role.toLowerCase()}`;

function deliveryAttemptIsCurrent(entry: NativeTaskDeliveryQueueEntry): boolean {
  return entry.isCurrent ? entry.isCurrent() : true;
}

function queueEpochIsCurrent(stopped: boolean, epoch: number, currentEpoch: number): boolean {
  return !stopped && epoch === currentEpoch;
}

/**
 * Internal native-agent delivery scheduler. It serializes delivery per
 * chatroom/role; it is not a task-update subscription or a Convex outbox.
 */
export class NativeTaskDeliveryQueue {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly epochs = new Map<string, number>();
  private stopped = false;
  private stopDrainPromise: Promise<void> = Promise.resolve();

  constructor(private readonly sender: Sender) {}

  enqueue(entry: NativeTaskDeliveryQueueEntry): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const key = roleKey(entry.task.chatroomId, entry.task.agentConfig.role);
    const epoch = this.epochs.get(key) ?? 0;
    this.epochs.set(key, epoch);
    const previous = this.tails.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        if (
          !queueEpochIsCurrent(this.stopped, epoch, this.epochs.get(key) ?? 0) ||
          !deliveryAttemptIsCurrent(entry)
        )
          return;
        await this.sender(entry);
      });
    this.tails.set(key, next);
    void next.then(
      () => {
        if (this.tails.get(key) === next) this.tails.delete(key);
      },
      () => {
        if (this.tails.get(key) === next) this.tails.delete(key);
      }
    );
    return next;
  }

  // This role-scoped contract is consumed by the lifecycle gate in the next slice.
  /** Invalidates queued work immediately, then drains the previous role tail. */
  invalidateRole(
    chatroomId: string,
    role: string,
    options?: { timeoutMs?: number | undefined }
  ): Promise<void> {
    const key = roleKey(chatroomId, role);
    const invalidatedEpoch = (this.epochs.get(key) ?? 0) + 1;
    this.epochs.set(key, invalidatedEpoch);
    // Return an idle role queue to the clean baseline. A newer enqueue during
    // the drain keeps its tail and epoch entry, so only an untouched queue clears.
    const clearIdleRole = (): void => {
      if (this.tails.get(key) === undefined && this.epochs.get(key) === invalidatedEpoch) {
        this.epochs.delete(key);
      }
    };
    const previous = this.tails.get(key);
    if (!previous) {
      clearIdleRole();
      return Promise.resolve();
    }
    const timeoutMs = options?.timeoutMs ?? ROLE_DELIVERY_DRAIN_TIMEOUT_MS;
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        console.warn(
          `[NativeTaskDeliveryQueue] role delivery drain timed out room=${chatroomId} role=${role}`
        );
        // Detach the hung tail so a later enqueue for the role is not chained behind it.
        if (this.tails.get(key) === previous) this.tails.delete(key);
        finish();
      }, timeoutMs);
      timer.unref?.();
      void previous
        .catch(() => undefined)
        .then(() => {
          clearIdleRole();
          finish();
        });
    });
  }

  /** Read-only keys of active role tails and epochs for diagnostics. */
  debugState(): { tails: readonly string[]; epochs: readonly string[] } {
    return { tails: [...this.tails.keys()], epochs: [...this.epochs.keys()] };
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const [key, epoch] of this.epochs) this.epochs.set(key, epoch + 1);
    const tails = [...this.tails.values()];
    this.tails.clear();
    // Keep synchronous stop callers compatible while allowing shutdown to
    // await every sender that was already running when the queue was fenced.
    this.stopDrainPromise = Promise.allSettled(tails).then(() => undefined);
  }

  stopAndDrain(): Promise<void> {
    this.stop();
    return this.stopDrainPromise;
  }
}
