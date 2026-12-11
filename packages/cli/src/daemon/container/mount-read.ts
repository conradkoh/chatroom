/**
 * Wait for a read-only bind mount to settle.
 *
 * Docker fixes a bind mount at `create` time. The host writes the mounted file
 * in place before `start`, but the container can still observe the empty file
 * that Docker bound for a moment after it starts. A read that fails this way is
 * not a real credential failure, so retry it for a bounded time.
 */

/** Default time to wait for a mount to settle. */
const MOUNT_RETRY_MS = 5_000;
/** Default pause between attempts. */
const MOUNT_RETRY_INTERVAL_MS = 100;

/** A read that found its mount not ready yet. The caller may retry. */
export class MountNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MountNotReadyError';
  }
}

export interface MountRetryOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when the error says the mount is not ready and time remains. */
function isMountSettling(error: unknown, deadline: number): boolean {
  return error instanceof MountNotReadyError && Date.now() < deadline;
}

/**
 * Run one synchronous read and retry a `MountNotReadyError` until the deadline.
 * Any other error is a real failure and propagates on the first attempt.
 */
export async function readWhenMountSettles<T>(
  read: () => T,
  options: MountRetryOptions = {}
): Promise<T> {
  const { timeoutMs = MOUNT_RETRY_MS, intervalMs = MOUNT_RETRY_INTERVAL_MS } = options;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      return read();
    } catch (error) {
      if (!isMountSettling(error, deadline)) throw error;
      await sleep(intervalMs);
    }
  }
}
