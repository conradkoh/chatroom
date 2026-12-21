import { NATIVE_DELIVERY_RECONCILE_MS } from '@workspace/backend/config/reliability.js';

export interface TaskReadDiscrepancyWatcher {
  start(): void;
  stop(): void;
  /** Clears role-scoped evidence held for discrepancy evaluation. */
  clearRole(chatroomId: string, role: string): void;
}

export function createTaskReadDiscrepancyWatcher(deps: {
  evaluate: () => void | Promise<void>;
  isStopped: () => boolean;
  intervalMs?: number;
  /** Clears the role-scoped evidence the evaluator reads (work evidence and read tokens). */
  clearRoleEvidence?: ((chatroomId: string, role: string) => void) | undefined;
}): TaskReadDiscrepancyWatcher {
  const intervalMs = deps.intervalMs ?? NATIVE_DELIVERY_RECONCILE_MS;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stop = (): void => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  return {
    start: () => {
      if (timer) return;
      timer = setInterval(() => {
        if (deps.isStopped()) return;
        try {
          void Promise.resolve(deps.evaluate()).catch((error: unknown) => {
            console.warn('[TaskService] task-read discrepancy evaluation failed:', error);
          });
        } catch (error) {
          console.warn('[TaskService] task-read discrepancy evaluation failed:', error);
        }
      }, intervalMs);
      timer.unref?.();
    },
    stop,
    clearRole: (chatroomId, role) => {
      deps.clearRoleEvidence?.(chatroomId, role);
    },
  };
}
