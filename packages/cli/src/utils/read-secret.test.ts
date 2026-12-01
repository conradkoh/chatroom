import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_SECRET_INPUT_TIMEOUT_MS,
  ReadSecretError,
  readSecret,
  type ReadSecretDeps,
} from './read-secret.js';

interface Harness {
  readonly deps: ReadSecretDeps;
  readonly input: PassThrough;
  readonly signals: EventEmitter;
  readonly stderr: string[];
  readonly raw: { value: boolean; writes: boolean[] };
  readonly pauseCount: () => number;
}

/**
 * Real Node streams and EventEmitter at the external IO boundary. Only terminal
 * flags and raw-mode recording are synthesized, because a test process has no
 * controlling terminal.
 */
function makeHarness(options: { tty?: boolean; raw?: boolean } = {}): Harness {
  const input = new PassThrough();
  const signals = new EventEmitter();
  const stderr: string[] = [];
  const raw = { value: options.raw === true, writes: [] as boolean[] };
  let pauses = 0;

  const stdin = {
    isTTY: options.tty === true,
    get isRaw() {
      return raw.value;
    },
    setRawMode(value: boolean) {
      raw.writes.push(value);
      raw.value = value;
    },
    setEncoding(encoding: BufferEncoding) {
      input.setEncoding(encoding);
    },
    resume() {
      input.resume();
    },
    pause() {
      pauses += 1;
      input.pause();
    },
    on(event: string, listener: (...args: never[]) => void) {
      input.on(event, listener as (value: unknown) => void);
      return stdin;
    },
    off(event: string, listener: (...args: never[]) => void) {
      input.off(event, listener as (value: unknown) => void);
      return stdin;
    },
  };

  const deps = {
    stdin,
    stderr: {
      write(chunk: string) {
        stderr.push(String(chunk));
        return true;
      },
    },
    signals: {
      on(event: string, listener: (...args: never[]) => void) {
        signals.on(event, listener as (value: unknown) => void);
        return signals;
      },
      off(event: string, listener: (...args: never[]) => void) {
        signals.off(event, listener as (value: unknown) => void);
        return signals;
      },
    },
  } as unknown as ReadSecretDeps;

  return { deps, input, signals, stderr, raw, pauseCount: () => pauses };
}

/** Lets stream nextTick/microtask work and fake timers advance together. */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

function expectPending(promise: Promise<unknown>): void {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  expect(settled).toBe(false);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('readSecret', () => {
  it('trims piped stdin', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    h.input.end('  sk-ant-oat-test\n');
    await flush();

    await expect(pending).resolves.toBe('sk-ant-oat-test');
  });

  it('returns an empty string for empty piped stdin', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    h.input.end();
    await flush();

    await expect(pending).resolves.toBe('');
  });

  it('announces the wait immediately and treats a newline as data, not EOF', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });

    expect(h.stderr).toEqual([
      'Reading credential from stdin (timeout: 1 seconds). Complete token setup; its output must close stdin. Press Ctrl-C to cancel.\n',
    ]);

    h.input.write('sk-ant-oat-partial\n');
    await flush();
    expectPending(pending);

    h.input.end('rest');
    await flush();
    await expect(pending).resolves.toBe('sk-ant-oat-partial\nrest');
  });

  it('uses the 600000ms default deadline and does not reset it for data', async () => {
    const h = makeHarness();
    expect(DEFAULT_SECRET_INPUT_TIMEOUT_MS).toBe(600_000);
    const pending = readSecret(h.deps);
    const rejection = expect(pending).rejects.toMatchObject({ code: 'TIMED_OUT' });

    await vi.advanceTimersByTimeAsync(400_000);
    h.input.write('sk-ant-oat-late');
    await vi.advanceTimersByTimeAsync(199_999);
    expectPending(pending);

    await vi.advanceTimersByTimeAsync(1);
    await rejection;
  });

  it('times out an open silent pipe without waiting for EOF', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'TIMED_OUT' });

    await vi.advanceTimersByTimeAsync(1000);
    await rejection;
    expect(h.stderr[0]).toContain('timeout: 1 seconds');
  });

  it('times out a partially written pipe that never closes', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'TIMED_OUT' });

    h.input.write('partial');
    await vi.advanceTimersByTimeAsync(1000);
    await rejection;
  });

  it('resolves when a delayed producer closes before the deadline', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });

    await vi.advanceTimersByTimeAsync(500);
    h.input.end('sk-ant-oat-late\n');
    await vi.advanceTimersByTimeAsync(0);

    await expect(pending).resolves.toBe('sk-ant-oat-late');
  });

  it('cancels a pipe read on SIGINT', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });

    h.signals.emit('SIGINT');
    await rejection;
  });

  it('rejects READ_FAILED on a stream error', async () => {
    const h = makeHarness();
    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'READ_FAILED' });

    h.input.emit('error', new Error('boom'));
    await rejection;
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    'rejects a programmatic timeout of %s before any IO',
    (timeoutMs) => {
      const h = makeHarness();
      h.input.on('data', () => undefined);

      expect(() => readSecret(h.deps, undefined, { timeoutMs })).toThrow(RangeError);
      expect(h.stderr).toEqual([]);
      expect(h.raw.writes).toEqual([]);
      expect(h.input.listenerCount('data')).toBe(1);
      expect(h.input.listenerCount('end')).toBe(0);
      expect(h.input.listenerCount('error')).toBe(0);
      expect(h.signals.listenerCount('SIGINT')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    }
  );
});

describe('readSecret on a terminal', () => {
  it('shows the prompt once, hides input, and submits on Enter with cleanup', async () => {
    const h = makeHarness({ tty: true });
    const unrelated = (): void => undefined;
    h.input.on('data', unrelated);

    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();
    expect(h.stderr).toEqual(['hidden: ']);
    expect(h.raw.writes).toEqual([true]);

    h.input.write('  sk-ant-oat-typed\r');
    await flush();
    await expect(pending).resolves.toBe('sk-ant-oat-typed');

    expect(h.stderr).toEqual(['hidden: ', '\n']);
    expect(h.stderr.join('')).not.toContain('sk-ant-oat-typed');
    expect(h.raw.writes).toEqual([true, false]);
    expect(h.raw.value).toBe(false);
    expect(h.input.listenerCount('data')).toBe(1);
    expect(h.input.listenerCount('end')).toBe(0);
    expect(h.input.listenerCount('error')).toBe(0);
    expect(h.signals.listenerCount('SIGINT')).toBe(0);
    expect(h.pauseCount()).toBe(1);
    expect(h.input.isPaused()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('submits the first terminator and ignores later characters in the same chunk', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.write('abc\rmore');
    await flush();

    await expect(pending).resolves.toBe('abc');
  });

  it('erases with DEL and backspace', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.write('sk-ant-oX\u007fY\bZ\r');
    await flush();

    await expect(pending).resolves.toBe('sk-ant-oZ');
  });

  it('submits a nonempty value on Ctrl-D', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.write('sk-ant-oat-d\u0004');
    await flush();

    await expect(pending).resolves.toBe('sk-ant-oat-d');
  });

  it('submits empty input on Ctrl-D', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.write('\u0004');
    await flush();

    await expect(pending).resolves.toBe('');
  });

  it('submits accumulated input on a real end', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.end('sk-ant-oat-eof');
    await flush();

    await expect(pending).resolves.toBe('sk-ant-oat-eof');
  });

  it('cancels on a Ctrl-C byte', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    await flush();

    h.input.write('partial\u0003');
    await rejection;
    expect(h.raw.writes).toEqual([true, false]);
  });

  it('cancels on a process SIGINT', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    await flush();

    h.signals.emit('SIGINT');
    await rejection;
  });

  it('times out without a terminator', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'TIMED_OUT' });
    await flush();

    h.input.write('partial');
    await vi.advanceTimersByTimeAsync(1000);
    await rejection;
    expect(h.raw.writes).toEqual([true, false]);
    expect(h.stderr).toEqual(['hidden: ', '\n']);
  });

  it('rejects READ_FAILED on a terminal stream error', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'READ_FAILED' });
    await flush();

    h.input.emit('error', new Error('boom'));
    await rejection;
  });

  it('preserves raw mode that was already enabled', async () => {
    const h = makeHarness({ tty: true, raw: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.write('sk-ant-oat-raw\r');
    await flush();

    await expect(pending).resolves.toBe('sk-ant-oat-raw');
    expect(h.raw.writes).toEqual([]);
    expect(h.raw.value).toBe(true);
  });

  it('settles once and ignores late data, end and timer events', async () => {
    const h = makeHarness({ tty: true });
    let settlements = 0;
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 }).then(
      (value) => {
        settlements += 1;
        return value;
      },
      (error: unknown) => {
        settlements += 1;
        throw error;
      }
    );
    await flush();

    h.input.write('first\r');
    await flush();
    await expect(pending).resolves.toBe('first');
    expect(settlements).toBe(1);

    h.input.write('second\r');
    h.input.end('third');
    await vi.advanceTimersByTimeAsync(5000);

    expect(settlements).toBe(1);
    expect(h.stderr.filter((chunk) => chunk === '\n')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not expose the secret in a typed error message', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 });
    const rejection = expect(pending).rejects.toBeInstanceOf(ReadSecretError);
    await flush();

    h.input.write('sk-ant-oat-secret');
    await vi.advanceTimersByTimeAsync(1000);
    const error = await pending.catch((e: unknown) => e);
    await rejection;

    expect(error).toBeInstanceOf(ReadSecretError);
    expect((error as Error).message).not.toContain('sk-ant-oat-secret');
  });
});
