/**
 * Read a secret without echo, under a total input deadline.
 *
 * Non-interactive stdin (pipe, CI) is announced on stderr and read to EOF.
 * Newlines are data, not EOF: `claude setup-token | chatroom ... set` can take
 * minutes in a browser before it writes the token. On a TTY raw mode is entered
 * before the prompt is written so nothing typed is echoed. Enter or Ctrl-D
 * submits, and Ctrl-C cancels. Every outcome
 * removes this reader's listeners, clears its timer, pauses stdin and restores
 * raw mode, so late stream events cannot settle a second time.
 *
 * The returned value is trimmed but not validated; content policy belongs to
 * the command that knows which provider the secret is for.
 */

export const DEFAULT_SECRET_INPUT_TIMEOUT_MS = 600_000;

export interface ReadSecretOptions {
  readonly timeoutMs?: number;
}

export type ReadSecretErrorCode = 'CANCELLED' | 'TIMED_OUT' | 'READ_FAILED';

/** Input policy/IO failure boundary; messages never contain the secret. */
export class ReadSecretError extends Error {
  constructor(
    readonly code: ReadSecretErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ReadSecretError';
  }
}

export interface ReadSecretDeps {
  stdin: Pick<
    NodeJS.ReadStream,
    'isTTY' | 'isRaw' | 'setRawMode' | 'resume' | 'pause' | 'setEncoding' | 'on' | 'off'
  >;
  stderr: Pick<NodeJS.WriteStream, 'write'>;
  signals: Pick<NodeJS.Process, 'on' | 'off'>;
}

export function createDefaultReadSecretDeps(): ReadSecretDeps {
  return { stdin: process.stdin, stderr: process.stderr, signals: process };
}

const DEFAULT_PROMPT = 'Credential (input hidden): ';

/** Timeout is user-facing policy, so guard the programmatic range before any IO. */
// fallow-ignore-next-line complexity
function resolveTimeoutMs(options: ReadSecretOptions | undefined): number {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SECRET_INPUT_TIMEOUT_MS;
  if (
    !Number.isFinite(timeoutMs) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2_147_483_647
  ) {
    throw new RangeError('readSecret timeoutMs must be an integer from 1 to 2147483647');
  }
  return timeoutMs;
}

export function readSecret(
  deps: ReadSecretDeps = createDefaultReadSecretDeps(),
  prompt: string = DEFAULT_PROMPT,
  options?: ReadSecretOptions
): Promise<string> {
  const timeoutMs = resolveTimeoutMs(options);
  const seconds = timeoutMs / 1000;
  const { stdin, stderr, signals } = deps;
  const isTTY = stdin.isTTY === true;

  // One promise executor owns every terminal outcome and its cleanup.
  // fallow-ignore-next-line complexity
  return new Promise<string>((resolve, reject) => {
    let value = '';
    let settled = false;
    let promptWritten = false;
    let restoredRawMode = false;
    const previousRawMode = isTTY ? stdin.isRaw === true : false;

    // One release path for resolve and reject: no listener, timer or raw mode
    // may outlive the promise, and a late event must find `settled` already set.
    const release = (): void => {
      clearTimeout(timer);
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.off('error', onError);
      signals.off('SIGINT', onSigint);
      try {
        stdin.pause();
      } catch {
        // A closed stream may reject pause; there is nothing left to clean up.
      }
      if (restoredRawMode) {
        try {
          stdin.setRawMode(previousRawMode);
        } catch {
          // Terminal already gone; the process is settling anyway.
        }
        restoredRawMode = false;
      }
      value = '';
    };

    // fallow-ignore-next-line complexity
    const settle = (error: ReadSecretError | null): void => {
      if (settled) return;
      settled = true;
      const text = value;
      release();
      if (isTTY && promptWritten) stderr.write('\n');
      if (error) reject(error);
      else resolve(text.trim());
    };

    const onSubmit = (): void => settle(null);
    const onCancel = (): void =>
      settle(new ReadSecretError('CANCELLED', 'Credential input cancelled.'));
    const onDeadline = (): void =>
      settle(
        new ReadSecretError('TIMED_OUT', `Credential input timed out after ${seconds} seconds.`)
      );
    const onReadFailed = (): void =>
      settle(new ReadSecretError('READ_FAILED', 'Could not read credential input.'));

    // fallow-ignore-next-line complexity
    const onData = (chunk: string): void => {
      if (settled) return;
      if (!isTTY) {
        value += chunk;
        return;
      }
      for (const char of chunk) {
        if (char === '\r' || char === '\n' || char === '\u0004') {
          onSubmit();
          return;
        }
        if (char === '\u0003') {
          onCancel();
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };

    const onEnd = (): void => onSubmit();
    const onError = (): void => onReadFailed();
    const onSigint = (): void => onCancel();

    const timer = setTimeout(onDeadline, timeoutMs);

    try {
      stdin.setEncoding('utf8');
      stdin.on('data', onData);
      stdin.on('end', onEnd);
      stdin.on('error', onError);
      signals.on('SIGINT', onSigint);

      if (!isTTY) {
        stderr.write(
          `Reading credential from stdin (timeout: ${seconds} seconds). Complete token setup; its output must close stdin. Press Ctrl-C to cancel.\n`
        );
        stdin.resume();
        return;
      }

      // Enter raw mode before showing the prompt so typed bytes cannot echo
      // between the prompt and raw mode taking effect.
      if (!previousRawMode) {
        stdin.setRawMode(true);
        restoredRawMode = true;
      }
      stdin.resume();
      if (prompt) {
        stderr.write(prompt);
        promptWritten = true;
      }
    } catch {
      // A stream that cannot be configured fails as a read failure, not a hang.
      onReadFailed();
    }
  });
}
