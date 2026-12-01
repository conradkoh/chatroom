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

interface SettlementState {
  settled: boolean;
}

/**
 * Observes settlement asynchronously. A synchronous flag cannot see a promise
 * settle in the same tick, so this attaches both observers before time advances.
 */
function trackSettlement(promise: Promise<unknown>): SettlementState {
  const state: SettlementState = { settled: false };
  void promise.then(
    () => {
      state.settled = true;
    },
    () => {
      state.settled = true;
    }
  );
  return state;
}

type Outcome =
  | { readonly status: 'resolved'; readonly value: string }
  | { readonly status: 'rejected'; readonly code: string };

interface Observed {
  readonly outcome: Promise<Outcome>;
  readonly settlements: () => number;
}

/** Counts observed settlements and turns both results into a value. */
function observe(promise: Promise<string>): Observed {
  let settlements = 0;
  const outcome = promise.then(
    (value) => {
      settlements += 1;
      return { status: 'resolved' as const, value };
    },
    (error: unknown) => {
      settlements += 1;
      return { status: 'rejected' as const, code: (error as ReadSecretError).code };
    }
  );
  return { outcome, settlements: () => settlements };
}

interface Baseline {
  readonly data: unknown[];
  readonly end: unknown[];
  readonly error: unknown[];
  readonly sigint: unknown[];
}

/** Unrelated adapter-boundary listeners that must survive the reader. */
function attachSentinels(h: Harness): void {
  const sentinel = (): void => undefined;
  h.input.on('data', sentinel);
  h.input.on('end', sentinel);
  h.input.on('error', sentinel);
  h.signals.on('SIGINT', sentinel);
}

function captureBaseline(h: Harness): Baseline {
  return {
    data: h.input.listeners('data'),
    end: h.input.listeners('end'),
    error: h.input.listeners('error'),
    sigint: h.signals.listeners('SIGINT'),
  };
}

const WAITING_NOTICE =
  'Reading credential from stdin (timeout: 1 seconds). Complete token setup; its output must close stdin. Press Ctrl-C to cancel.\n';

/** Cleanup shared by every outcome: listeners, timer, pause and raw mode. */
function expectReleased(h: Harness, baseline: Baseline): void {
  expect(h.input.listeners('data')).toEqual(baseline.data);
  expect(h.input.listeners('end')).toEqual(baseline.end);
  expect(h.input.listeners('error')).toEqual(baseline.error);
  expect(h.signals.listeners('SIGINT')).toEqual(baseline.sigint);
  expect(vi.getTimerCount()).toBe(0);
  expect(h.pauseCount()).toBe(1);
  expect(h.input.isPaused()).toBe(true);
}

function expectTerminalCleanup(h: Harness, priorRaw: boolean, baseline: Baseline): void {
  expectReleased(h, baseline);
  expect(h.raw.value).toBe(priorRaw);
  expect(h.raw.writes).toEqual(priorRaw ? [] : [true, false]);
  expect(h.stderr).toEqual(['hidden: ', '\n']);
}

function expectPipeCleanup(h: Harness, baseline: Baseline): void {
  expectReleased(h, baseline);
  expect(h.raw.value).toBe(false);
  expect(h.raw.writes).toEqual([]);
  expect(h.stderr).toEqual([WAITING_NOTICE]);
}

interface MatrixRow {
  readonly name: string;
  readonly act: (h: Harness) => Promise<void>;
  readonly outcome: Outcome;
}

const terminalRows: readonly MatrixRow[] = [
  {
    name: 'Enter success',
    act: async (h) => {
      h.input.write('value\r');
      await flush();
    },
    outcome: { status: 'resolved', value: 'value' },
  },
  {
    name: 'EOF',
    act: async (h) => {
      h.input.end('value');
      await flush();
    },
    outcome: { status: 'resolved', value: 'value' },
  },
  {
    name: 'Ctrl-D',
    act: async (h) => {
      h.input.write('value\u0004');
      await flush();
    },
    outcome: { status: 'resolved', value: 'value' },
  },
  {
    name: 'Ctrl-C',
    act: async (h) => {
      h.input.write('partial\u0003');
      await flush();
    },
    outcome: { status: 'rejected', code: 'CANCELLED' },
  },
  {
    name: 'SIGINT',
    act: async (h) => {
      h.signals.emit('SIGINT');
      await flush();
    },
    outcome: { status: 'rejected', code: 'CANCELLED' },
  },
  {
    name: 'stream error',
    act: async (h) => {
      h.input.emit('error', new Error('boom'));
      await flush();
    },
    outcome: { status: 'rejected', code: 'READ_FAILED' },
  },
  {
    name: 'deadline',
    act: async (h) => {
      h.input.write('partial');
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    },
    outcome: { status: 'rejected', code: 'TIMED_OUT' },
  },
];

const pipeRows: readonly MatrixRow[] = [
  {
    name: 'EOF',
    act: async (h) => {
      h.input.end('value');
      await flush();
    },
    outcome: { status: 'resolved', value: 'value' },
  },
  {
    name: 'SIGINT',
    act: async (h) => {
      h.signals.emit('SIGINT');
      await flush();
    },
    outcome: { status: 'rejected', code: 'CANCELLED' },
  },
  {
    name: 'stream error',
    act: async (h) => {
      h.input.emit('error', new Error('boom'));
      await flush();
    },
    outcome: { status: 'rejected', code: 'READ_FAILED' },
  },
  {
    name: 'deadline',
    act: async (h) => {
      h.input.write('partial');
      await vi.advanceTimersByTimeAsync(1000);
      await flush();
    },
    outcome: { status: 'rejected', code: 'TIMED_OUT' },
  },
];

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
    const settlement = trackSettlement(pending);

    expect(h.stderr).toEqual([WAITING_NOTICE]);

    h.input.write('sk-ant-oat-partial\n');
    await flush();
    expect(settlement.settled).toBe(false);

    h.input.end('rest');
    await flush();
    await expect(pending).resolves.toBe('sk-ant-oat-partial\nrest');
  });

  it('uses the 600000ms default deadline and does not reset it for data', async () => {
    const h = makeHarness();
    expect(DEFAULT_SECRET_INPUT_TIMEOUT_MS).toBe(600_000);
    const pending = readSecret(h.deps);
    const settlement = trackSettlement(pending);
    const rejection = expect(pending).rejects.toMatchObject({ code: 'TIMED_OUT' });

    await vi.advanceTimersByTimeAsync(400_000);
    h.input.write('sk-ant-oat-late');
    await vi.advanceTimersByTimeAsync(199_999);
    await flush();
    expect(settlement.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(settlement.settled).toBe(true);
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

describe('releases pipe reads for every public outcome', () => {
  it.each(pipeRows)('$name', async (row) => {
    const h = makeHarness();
    attachSentinels(h);
    const baseline = captureBaseline(h);

    const pending = readSecret(h.deps, undefined, { timeoutMs: 1000 });
    const settlement = trackSettlement(pending);
    const observed = observe(pending);
    await flush();
    expect(h.stderr).toEqual([WAITING_NOTICE]);

    await row.act(h);
    expect(await observed.outcome).toEqual(row.outcome);
    expect(observed.settlements()).toBe(1);
    expect(settlement.settled).toBe(true);
    expectPipeCleanup(h, baseline);
  });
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

  it('submits empty input on Ctrl-D', async () => {
    const h = makeHarness({ tty: true });
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 5000 });
    await flush();

    h.input.write('\u0004');
    await flush();

    await expect(pending).resolves.toBe('');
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

describe('cleans every terminal outcome', () => {
  for (const priorRaw of [false, true]) {
    describe(`prior raw=${priorRaw}`, () => {
      it.each(terminalRows)('$name', async (row) => {
        const h = makeHarness({ tty: true, raw: priorRaw });
        attachSentinels(h);
        const baseline = captureBaseline(h);

        const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 });
        const settlement = trackSettlement(pending);
        const observed = observe(pending);
        await flush();
        expect(h.stderr).toEqual(['hidden: ']);
        expect(h.raw.writes).toEqual(priorRaw ? [] : [true]);

        await row.act(h);
        expect(await observed.outcome).toEqual(row.outcome);
        expect(observed.settlements()).toBe(1);
        expect(settlement.settled).toBe(true);
        expectTerminalCleanup(h, priorRaw, baseline);
      });
    });
  }
});

describe('ignores late events after settlement', () => {
  it('keeps a success outcome and cleanup stable through late data, end and SIGINT', async () => {
    const h = makeHarness({ tty: true });
    attachSentinels(h);
    const baseline = captureBaseline(h);
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 });
    const observed = observe(pending);
    await flush();

    h.input.write('first\r');
    await flush();
    expect(await observed.outcome).toEqual({ status: 'resolved', value: 'first' });
    expect(observed.settlements()).toBe(1);

    const pauses = h.pauseCount();
    const rawWrites = [...h.raw.writes];

    h.input.emit('data', 'second\r');
    h.input.emit('end');
    h.signals.emit('SIGINT');
    await vi.advanceTimersByTimeAsync(5000);
    await flush();

    expect(observed.settlements()).toBe(1);
    expect(h.stderr.filter((chunk) => chunk === '\n')).toHaveLength(1);
    expect(h.pauseCount()).toBe(pauses);
    expect(h.raw.writes).toEqual(rawWrites);
    expectTerminalCleanup(h, false, baseline);
  });

  it('keeps a cancellation outcome and cleanup stable through late data, end, error, SIGINT and the deadline', async () => {
    const h = makeHarness({ tty: true });
    attachSentinels(h);
    const baseline = captureBaseline(h);
    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 });
    const observed = observe(pending);
    await flush();

    h.input.write('partial\u0003');
    await flush();
    expect(await observed.outcome).toEqual({ status: 'rejected', code: 'CANCELLED' });
    expect(observed.settlements()).toBe(1);

    const pauses = h.pauseCount();
    const rawWrites = [...h.raw.writes];

    h.input.emit('data', 'late\r');
    h.input.emit('end');
    h.input.emit('error', new Error('late'));
    h.signals.emit('SIGINT');
    await vi.advanceTimersByTimeAsync(5000);
    await flush();

    expect(observed.settlements()).toBe(1);
    expect(h.pauseCount()).toBe(pauses);
    expect(h.raw.writes).toEqual(rawWrites);
    expectTerminalCleanup(h, false, baseline);
  });
});

describe('settles once when end and the deadline coincide', () => {
  it.each([
    {
      order: 'end-first',
      expected: { status: 'resolved' as const, value: 'value' },
    },
    {
      order: 'deadline-first',
      expected: { status: 'rejected' as const, code: 'TIMED_OUT' },
    },
  ])('$order', async ({ order, expected }) => {
    const h = makeHarness({ tty: true });
    attachSentinels(h);
    const baseline = captureBaseline(h);
    let raceTimerFired = false;

    if (order === 'end-first') {
      setTimeout(() => {
        raceTimerFired = true;
        h.input.emit('end');
      }, 1000);
    }

    const pending = readSecret(h.deps, 'hidden: ', { timeoutMs: 1000 });
    const observed = observe(pending);

    if (order === 'deadline-first') {
      setTimeout(() => {
        raceTimerFired = true;
        h.input.emit('end');
      }, 1000);
    }

    h.input.write('value');
    await flush();

    await vi.advanceTimersByTimeAsync(1000);
    await flush();

    expect(raceTimerFired).toBe(true);
    expect(await observed.outcome).toEqual(expected);
    expect(observed.settlements()).toBe(1);
    expectTerminalCleanup(h, false, baseline);

    const pauses = h.pauseCount();
    const rawWrites = [...h.raw.writes];

    h.input.emit('data', 'late\r');
    h.input.emit('end');
    h.signals.emit('SIGINT');
    await vi.advanceTimersByTimeAsync(5000);
    await flush();

    expect(observed.settlements()).toBe(1);
    expect(h.pauseCount()).toBe(pauses);
    expect(h.raw.writes).toEqual(rawWrites);
    expectTerminalCleanup(h, false, baseline);
  });
});
