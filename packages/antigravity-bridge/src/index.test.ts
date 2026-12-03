import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  assertSidecarScript,
  openAntigravitySidecar,
  probeAntigravity,
  reapAntigravityProcessGroup,
  type AntigravitySidecar,
  type SidecarExit,
  type SpawnProcess,
  type TurnEvent,
  type TurnTerminal,
} from './index';

const FIXTURE_PATH = fileURLToPath(new URL('../test/fixtures/fake-sidecar.mjs', import.meta.url));
const INTERPRETER = process.execPath;
const MODEL = 'gemini-4-hydrogen';

type SpawnCall = {
  command: string;
  args: string[];
  cwd: string | undefined;
  env: NodeJS.ProcessEnv;
};

type SpawnOptions = Parameters<typeof spawn>[2];

const openSidecars: AntigravitySidecar[] = [];
const spawnCalls: SpawnCall[] = [];
const spawnedChildren: ChildProcess[] = [];

/** Replaces the python tail of the argv contract with the Node fixture, keeping the rest observable. */
function fixtureSpawn(): SpawnProcess {
  const wrapped = (
    command: string,
    args: readonly string[],
    options?: SpawnOptions
  ): ChildProcess => {
    const argv = [...args];
    spawnCalls.push({
      command,
      args: argv,
      cwd: typeof options?.cwd === 'string' ? options.cwd : undefined,
      env: options?.env ?? {},
    });
    const child = spawn(
      process.execPath,
      argv.includes('--probe') ? [FIXTURE_PATH, '--probe'] : [FIXTURE_PATH],
      options ?? {}
    );
    spawnedChildren.push(child);
    return child;
  };
  return wrapped as unknown as SpawnProcess;
}

function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHATROOM_ANTIGRAVITY_PYTHON: INTERPRETER,
    ...overrides,
  };
  delete env.GEMINI_API_KEY;
  for (const [key, value] of Object.entries(overrides)) env[key] = value;
  return env;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Condition was not met in time.');
}

async function openStarted(
  overrides: NodeJS.ProcessEnv = {}
): Promise<{ sidecar: AntigravitySidecar; diagnostics: string[] }> {
  const sidecar = openAntigravitySidecar({
    cwd: process.cwd(),
    env: baseEnv(overrides),
    spawn: fixtureSpawn(),
  });
  openSidecars.push(sidecar);
  const diagnostics: string[] = [];
  sidecar.onStderr((line) => diagnostics.push(line));
  await sidecar.start({ model: MODEL, systemPrompt: 'Answer briefly.' });
  return { sidecar, diagnostics };
}

async function runTurn(
  sidecar: AntigravitySidecar,
  turnId: number,
  prompt: string
): Promise<{ events: TurnEvent[]; terminal: TurnTerminal }> {
  const events: TurnEvent[] = [];
  const { completion } = await sidecar.startTurn({
    turnId,
    prompt,
    onEvent: (event) => events.push(event),
  });
  const terminal = await completion;
  return { events, terminal };
}

function textOf(events: TurnEvent[]): string {
  return events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])).join('');
}

function sessionDirectory(diagnostics: string[]): string {
  const line = diagnostics.find((entry) => entry.includes('fixture:start '));
  if (line === undefined) throw new Error('The fixture did not report its session directory.');
  const marker = 'dir=';
  const start = line.indexOf(marker);
  if (start < 0) throw new Error('The fixture did not report its session directory.');
  const rest = line.slice(start + marker.length);
  const end = rest.indexOf(' ');
  return end < 0 ? rest : rest.slice(0, end);
}

afterEach(async () => {
  vi.useRealTimers();
  for (const sidecar of openSidecars.splice(0)) {
    await sidecar.close().catch(() => {
      // A failed close is asserted inside the test that caused it.
    });
  }
  spawnCalls.length = 0;
  spawnedChildren.length = 0;
});

describe('probeAntigravity', () => {
  it('reports an installed SDK and never forwards the API key', async () => {
    const env = baseEnv({
      FAKE_PROBE: 'installed',
      FAKE_VERSION: '0.1.24',
      GEMINI_API_KEY: 'fake-key',
    });
    const result = await probeAntigravity({ env, spawn: fixtureSpawn() });

    expect(result).toEqual({ status: 'installed', version: '0.1.24' });
    expect(spawnCalls).toHaveLength(1);
    const call = spawnCalls[0];
    expect(call.command).toBe(INTERPRETER);
    expect(call.args.slice(0, 3)).toEqual(['-I', '-B', '-u']);
    expect(call.args[3].endsWith('antigravity-sidecar.py')).toBe(true);
    expect(statSync(call.args[3]).isFile()).toBe(true);
    expect(call.args[4]).toBe('--probe');
    expect(call.env.GEMINI_API_KEY).toBeUndefined();
  });

  it('passes unavailable and error probe results through', async () => {
    const unavailable = await probeAntigravity({
      env: baseEnv({
        FAKE_PROBE: 'unavailable',
        FAKE_REASON: 'google-antigravity is not installed.',
      }),
      spawn: fixtureSpawn(),
    });
    expect(unavailable).toEqual({
      status: 'unavailable',
      reason: 'google-antigravity is not installed.',
    });

    const error = await probeAntigravity({
      env: baseEnv({
        FAKE_PROBE: 'error',
        FAKE_REASON: 'The google-antigravity installation could not be imported.',
      }),
      spawn: fixtureSpawn(),
    });
    expect(error).toEqual({
      status: 'error',
      reason: 'The google-antigravity installation could not be imported.',
    });
  });

  it('reports unreadable output, non-zero exits and a missing interpreter', async () => {
    const garbage = await probeAntigravity({
      env: baseEnv({ FAKE_PROBE: 'garbage' }),
      spawn: fixtureSpawn(),
    });
    expect(garbage).toEqual({
      status: 'error',
      reason: 'Antigravity detection returned an unreadable result.',
    });

    const failed = await probeAntigravity({
      env: baseEnv({ FAKE_PROBE: 'exit' }),
      spawn: fixtureSpawn(),
    });
    expect(failed).toEqual({ status: 'error', reason: 'Antigravity detection failed (exit 3).' });

    const missing = await probeAntigravity({ env: { PATH: '/nonexistent-bin-directory' } });
    expect(missing).toEqual({
      status: 'unavailable',
      reason: 'Python 3 was not found. Install Python 3.10 or newer.',
    });

    const invalid = await probeAntigravity({
      env: baseEnv({ CHATROOM_ANTIGRAVITY_PYTHON: '/nonexistent/absolute/python3' }),
    });
    expect(invalid).toEqual({
      status: 'error',
      reason: 'CHATROOM_ANTIGRAVITY_PYTHON does not point to an executable file.',
    });
  });

  it('rejects a relative interpreter override without spawning', async () => {
    const result = await probeAntigravity({
      env: baseEnv({ CHATROOM_ANTIGRAVITY_PYTHON: 'python3' }),
      spawn: fixtureSpawn(),
    });
    expect(result).toEqual({
      status: 'error',
      reason: 'CHATROOM_ANTIGRAVITY_PYTHON must be an absolute path to a Python 3.10+ executable.',
    });
    expect(spawnCalls).toHaveLength(0);
  });

  it('times out a hanging probe and kills the interpreter', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = probeAntigravity({
      env: baseEnv({ FAKE_PROBE: 'hang' }),
      spawn: fixtureSpawn(),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pending;

    expect(result).toEqual({ status: 'error', reason: 'Antigravity detection timed out.' });
    vi.useRealTimers();
    const pid = spawnedChildren[spawnedChildren.length - 1]?.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    await waitUntil(() => !pidAlive(pid));
  });
});

describe('openAntigravitySidecar', () => {
  it('starts a session and runs one turn', async () => {
    const { sidecar, diagnostics } = await openStarted({ GEMINI_API_KEY: 'fake-key' });

    expect(spawnCalls).toHaveLength(1);
    const call = spawnCalls[0];
    expect(call.command).toBe(INTERPRETER);
    expect(call.args[3].endsWith('antigravity-sidecar.py')).toBe(true);
    expect(call.cwd).toBe(process.cwd());
    await waitUntil(() =>
      diagnostics.some((line) => line.includes('fixture:start model=gemini-4-hydrogen'))
    );

    const { events, terminal } = await runTurn(sidecar, 1, 'Say hello');
    expect(events.map((event) => event.type)).toEqual([
      'thought',
      'toolCall',
      'text',
      'text',
      'usage',
    ]);
    expect(events[0]).toEqual({ type: 'thought', turnId: 1, delta: 'Planning.' });
    expect(events[1]).toMatchObject({
      type: 'toolCall',
      turnId: 1,
      name: 'run_command',
      callId: 'call-1',
    });
    expect(textOf(events)).toBe('Hello');
    const usage = events.find((event) => event.type === 'usage');
    expect(usage?.type === 'usage' ? usage.usage.totalTokens : undefined).toBe(16);
    expect(terminal).toEqual({ status: 'completed', turnId: 1, stopReason: 'UNSPECIFIED' });
    expect(JSON.stringify(events)).not.toContain('fake-key');
  });

  it('runs two turns in one process with increasing ids', async () => {
    const { sidecar } = await openStarted();

    const first = await runTurn(sidecar, 1, 'one');
    const second = await runTurn(sidecar, 2, 'two');

    expect(first.terminal.status).toBe('completed');
    expect(second.terminal.status).toBe('completed');
    expect(second.events.every((event) => event.turnId === 2)).toBe(true);
    await expect(
      sidecar.startTurn({ turnId: 1, prompt: 'again', onEvent: () => {} })
    ).rejects.toThrow('Antigravity turn ids must increase.');
  });

  it('delivers the ACK before events when a fast turn shares one pipe read', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'fast-complete' });

    let ackObserved = false;
    const beforeAck: TurnEvent[] = [];
    const afterAck: TurnEvent[] = [];
    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'Go',
      onEvent: (event) => (ackObserved ? afterAck : beforeAck).push(event),
    });
    ackObserved = true;
    const terminal = await completion;

    expect(beforeAck).toEqual([]);
    expect(afterAck.length).toBeGreaterThan(0);
    expect(terminal.status).toBe('completed');
  });

  it('reassembles a multibyte delta split across pipe writes', async () => {
    const { sidecar } = await openStarted({
      FAKE_TURN: 'split-multibyte',
      FAKE_DELTA: 'héllo 🌍',
    });

    const { events, terminal } = await runTurn(sidecar, 1, 'Say hello');

    expect(textOf(events)).toBe('héllo 🌍');
    expect(terminal.status).toBe('completed');
  });

  it('accepts CRLF-terminated frames', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'crlf' });

    const { events, terminal } = await runTurn(sidecar, 1, 'Say hello');

    expect(terminal.status).toBe('completed');
    expect(textOf(events)).toBe('Hello');
  });

  it.each(['oversize-line', 'oversize-partial'] as const)(
    'faults the session on an over-limit frame (%s)',
    async (mode) => {
      const { sidecar } = await openStarted({ FAKE_TURN: mode });

      const { completion } = await sidecar.startTurn({
        turnId: 1,
        prompt: 'x',
        onEvent: () => {},
      });
      const terminal = await completion;

      expect(terminal).toMatchObject({
        status: 'failed',
        turnId: 1,
        error: { kind: 'transport' },
        sessionUsable: false,
      });
      await expect(
        sidecar.startTurn({ turnId: 2, prompt: 'x', onEvent: () => {} })
      ).rejects.toThrow('The Antigravity sidecar is not running.');
    }
  );

  it.each(['malformed', 'unknown-method', 'future-reply'] as const)(
    'faults the session once and kills the process on a bad frame (%s)',
    async (mode) => {
      const { sidecar } = await openStarted({ FAKE_TURN: mode });

      const { completion } = await sidecar.startTurn({
        turnId: 1,
        prompt: 'x',
        onEvent: () => {},
      });
      const terminal = await completion;

      expect(terminal).toMatchObject({
        status: 'failed',
        error: { kind: 'transport' },
        sessionUsable: false,
      });
      await waitUntil(() => !pidAlive(sidecar.pid));
    }
  );

  it.each(['late-reply', 'late-event'] as const)(
    'drops late duplicate frames and keeps the session usable (%s)',
    async (mode) => {
      const { sidecar } = await openStarted({ FAKE_TURN: mode });

      expect((await runTurn(sidecar, 1, 'one')).terminal.status).toBe('completed');
      expect((await runTurn(sidecar, 2, 'two')).terminal.status).toBe('completed');
    }
  );

  it('reports a post-ACK failure without rejecting startTurn', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'post-ack-fail' });

    const { events, terminal } = await runTurn(sidecar, 1, 'x');

    expect(events).toEqual([]);
    expect(terminal).toEqual({
      status: 'failed',
      turnId: 1,
      error: { kind: 'quota', message: 'Quota exhausted for this project.' },
      stopReason: 'QUOTA_EXHAUSTED',
      sessionUsable: true,
    });
  });

  it('settles a duplicate terminal once and keeps the session usable', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'duplicate-terminal' });

    const terminal = (await runTurn(sidecar, 1, 'x')).terminal;

    expect(terminal).toEqual({ status: 'completed', turnId: 1, stopReason: 'UNSPECIFIED' });
    expect((await runTurn(sidecar, 2, 'y')).terminal.status).toBe('completed');
  });

  it('rejects a pre-ACK busy error and recovers on a fresh session', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'busy' });
    await expect(sidecar.startTurn({ turnId: 1, prompt: 'x', onEvent: () => {} })).rejects.toThrow(
      'The Antigravity session is busy.'
    );

    const fresh = await openStarted({ FAKE_TURN: 'complete' });
    expect((await runTurn(fresh.sidecar, 1, 'x')).terminal.status).toBe('completed');
  });

  it('rejects a locally busy turn without writing a second request', async () => {
    const { sidecar, diagnostics } = await openStarted({ FAKE_TURN: 'complete' });

    const first = await sidecar.startTurn({ turnId: 1, prompt: 'one', onEvent: () => {} });
    await expect(
      sidecar.startTurn({ turnId: 2, prompt: 'two', onEvent: () => {} })
    ).rejects.toThrow('The Antigravity session is busy.');
    const terminal = await first.completion;

    expect(terminal.status).toBe('completed');
    await waitUntil(
      () => diagnostics.filter((line) => line.startsWith('fixture:turn ')).length === 1
    );
    expect(diagnostics.filter((line) => line.startsWith('fixture:start '))).toHaveLength(1);
  });

  it('interrupts an active turn and refuses an unknown one', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'interrupt' });

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    await expect(sidecar.interrupt(1)).resolves.toBe(true);
    const terminal = await completion;

    expect(terminal).toMatchObject({
      status: 'aborted',
      turnId: 1,
      error: { kind: 'cancelled' },
      sessionUsable: true,
    });
    await expect(sidecar.interrupt(9)).resolves.toBe(false);
  });

  it('aborts a turn interrupted before the sidecar reported any event', async () => {
    const { sidecar, diagnostics } = await openStarted({ FAKE_TURN: 'startup-interrupt' });
    const events: TurnEvent[] = [];

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: (event) => events.push(event),
    });
    await waitUntil(() => diagnostics.some((line) => line.startsWith('fixture:startup-pending ')));

    let settled = false;
    void completion.then(() => {
      settled = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    await expect(sidecar.interrupt(1)).resolves.toBe(true);
    const terminal = await completion;

    await waitUntil(() => diagnostics.some((line) => line.startsWith('fixture:startup-cancel ')));
    expect(events).toEqual([]);
    expect(terminal).toEqual({
      status: 'aborted',
      turnId: 1,
      error: { kind: 'cancelled', message: 'The Antigravity turn was cancelled.' },
      sessionUsable: true,
    });
  });

  it.each([
    'QUOTA_EXHAUSTED',
    'MAX_MODEL_CALLS_EXCEEDED',
    'MAX_TOOL_CALLS_EXCEEDED',
    'MAX_INPUT_TOKENS_EXCEEDED',
    'MAX_OUTPUT_TOKENS_EXCEEDED',
    'MAX_TOTAL_TOKENS_EXCEEDED',
  ] as const)('reports the %s stop reason', async (stopReason) => {
    const expectedKind = stopReason === 'QUOTA_EXHAUSTED' ? 'quota' : 'budget';
    const { sidecar } = await openStarted({
      FAKE_TURN: 'stop-reason',
      FAKE_STOP_REASON: stopReason,
      FAKE_ERROR_KIND: expectedKind,
    });

    const { events, terminal } = await runTurn(sidecar, 1, 'x');

    expect(events).toEqual([]);
    expect(terminal).toEqual({
      status: 'failed',
      turnId: 1,
      error: {
        kind: expectedKind,
        message: 'The Antigravity turn stopped before it finished.',
      },
      stopReason,
      sessionUsable: true,
    });
  });

  it('skips a tool call without a name and keeps the session usable', async () => {
    const { sidecar, diagnostics } = await openStarted({ FAKE_TURN: 'nameless-tool' });

    const first = await runTurn(sidecar, 1, 'x');
    await waitUntil(() => diagnostics.some((line) => line.startsWith('fixture:tool-skip ')));

    expect(first.events.some((event) => event.type === 'toolCall')).toBe(false);
    expect(textOf(first.events)).toBe('Hi');
    expect(first.terminal).toEqual({ status: 'completed', turnId: 1, stopReason: 'UNSPECIFIED' });

    expect((await runTurn(sidecar, 2, 'y')).terminal.status).toBe('completed');
  });

  it('reports a crash mid-turn through the terminal and onExit once', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'exit-mid-turn' });
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    const terminal = await completion;

    expect(terminal).toMatchObject({
      status: 'process_exited',
      turnId: 1,
      error: { kind: 'process_exit' },
      sessionUsable: false,
    });
    await waitUntil(() => exits.length === 1);
    expect(exits).toEqual([{ code: 4, signal: null }]);
    await expect(sidecar.close()).resolves.toBeUndefined();
  });

  it('reports a truncated frame followed by exit 5', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'truncate' });
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    const terminal = await completion;

    expect(terminal).toMatchObject({
      status: 'process_exited',
      error: { kind: 'process_exit' },
      sessionUsable: false,
    });
    await waitUntil(() => exits.length === 1);
    expect(exits).toEqual([{ code: 5, signal: null }]);
    const started = Date.now();
    await sidecar.close();
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('surfaces a provider startup failure', async () => {
    const sidecar = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_START: 'fail' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(sidecar);

    await expect(sidecar.start({ model: MODEL, systemPrompt: 'x' })).rejects.toThrow(
      'The Antigravity session could not start: Antigravity SDK requires GEMINI_API_KEY.'
    );
  });

  it('times out a hanging startup and kills the process', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sidecar = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_START: 'hang' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(sidecar);

    const pending = sidecar.start({ model: MODEL, systemPrompt: 'x' });
    const rejection = expect(pending).rejects.toThrow(
      'The Antigravity sidecar did not answer in time.'
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await rejection;
    vi.useRealTimers();
    await waitUntil(() => !pidAlive(sidecar.pid));
  });

  it('reports a startup exit through onExit', async () => {
    const sidecar = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_START: 'exit' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(sidecar);
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    await expect(sidecar.start({ model: MODEL, systemPrompt: 'x' })).rejects.toThrow(
      'The Antigravity sidecar exited.'
    );
    await waitUntil(() => exits.length === 1);
    expect(exits).toEqual([{ code: 1, signal: null }]);
  });

  it('forwards sanitised stderr and redacts the API key', async () => {
    const { diagnostics } = await openStarted({
      FAKE_SECRET: 'super-secret-value',
      GEMINI_API_KEY: 'super-secret-value',
    });

    await waitUntil(() => diagnostics.some((line) => line.includes('[redacted]')));
    expect(diagnostics.some((line) => line.includes('[redacted]'))).toBe(true);
    for (const line of diagnostics) {
      expect(line).not.toContain('super-secret-value');
      expect(/[\u0000-\u0008\u000b-\u001f\u007f]/.test(line)).toBe(false);
    }
  });

  it('redacts the credential from a provider failure, a startup detail and stderr', async () => {
    const secret = 'gemini-key-for-redaction';
    const { sidecar, diagnostics } = await openStarted({
      FAKE_SECRET: secret,
      GEMINI_API_KEY: secret,
      FAKE_TURN: 'secret-error',
    });

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    const terminal = await completion;
    if (terminal.status === 'completed') throw new Error('expected a failed turn');
    expect(terminal.error.message).toContain('[redacted]');
    expect(terminal.error.message).not.toContain(secret);

    await waitUntil(() => diagnostics.some((line) => line.includes('[redacted]')));
    for (const line of diagnostics) expect(line).not.toContain(secret);

    const failing = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_SECRET: secret, GEMINI_API_KEY: secret, FAKE_START: 'secret-fail' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(failing);
    let rejection = '';
    try {
      await failing.start({ model: MODEL, systemPrompt: 'x' });
      throw new Error('expected the startup to fail');
    } catch (error) {
      rejection = error instanceof Error ? error.message : String(error);
    }
    expect(rejection).toContain('[redacted]');
    expect(rejection).not.toContain(secret);
  });

  it.each([
    ['ack-mismatch', 'The Antigravity sidecar accepted an unexpected turn.'],
    ['ack-malformed', 'Antigravity sidecar sent an invalid turn id.'],
  ])('faults the session on a %s turn acknowledgement', async (mode, expected) => {
    const { sidecar } = await openStarted({ FAKE_TURN: mode });
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    await expect(sidecar.startTurn({ turnId: 1, prompt: 'x', onEvent: () => {} })).rejects.toThrow(
      expected
    );

    await waitUntil(() => exits.length === 1);
    expect(exits).toEqual([{ code: 1, signal: null }]);
    // Without the fix `activeTurn` stays set and this rejects as "busy" forever.
    await expect(sidecar.startTurn({ turnId: 2, prompt: 'x', onEvent: () => {} })).rejects.toThrow(
      'The Antigravity sidecar is not running.'
    );
    await expect(sidecar.close()).resolves.toBeUndefined();
  });

  it('faults the session when the sidecar closes its output mid-frame', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'close-stdout' });
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    const terminal = await completion;
    expect(terminal).toMatchObject({
      status: 'failed',
      turnId: 1,
      error: { kind: 'transport' },
      sessionUsable: false,
    });
    if (terminal.status === 'completed') throw new Error('expected a failed turn');
    expect(terminal.error.message).toContain('closed its output stream');

    await waitUntil(() => exits.length === 1);
    await expect(sidecar.startTurn({ turnId: 2, prompt: 'x', onEvent: () => {} })).rejects.toThrow(
      'The Antigravity sidecar is not running.'
    );
    await expect(sidecar.close()).resolves.toBeUndefined();
  });

  it('keeps the process exit when stdout closes before the exit is observed', async () => {
    const { sidecar } = await openStarted({ FAKE_TURN: 'close-stdout-then-exit' });
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    const terminal = await completion;

    expect(terminal).toMatchObject({
      status: 'process_exited',
      turnId: 1,
      error: { kind: 'process_exit' },
      sessionUsable: false,
    });
    await waitUntil(() => exits.length === 1);
    expect(exits).toEqual([{ code: 4, signal: null }]);
    await expect(sidecar.close()).resolves.toBeUndefined();
  });

  it('closes gracefully and idempotently, removing its scratch directory', async () => {
    const { sidecar, diagnostics } = await openStarted({ FAKE_SHUTDOWN: 'graceful' });
    await waitUntil(() => diagnostics.some((line) => line.includes('fixture:start ')));
    const sessionDir = sessionDirectory(diagnostics);
    const pid = sidecar.pid;

    const first = sidecar.close();
    const second = sidecar.close();
    expect(first).toBe(second);
    await first;
    await second;

    expect(pidAlive(pid)).toBe(false);
    expect(sessionDir.startsWith(join(tmpdir(), 'chatroom-antigravity-'))).toBe(true);
    expect(existsSync(sessionDir)).toBe(false);
    await expect(sidecar.close()).resolves.toBeUndefined();
  });

  it('forces teardown when the sidecar ignores shutdown', async () => {
    const { sidecar } = await openStarted({ FAKE_SHUTDOWN: 'ignore' });
    const pid = sidecar.pid;

    await sidecar.close();

    expect(pidAlive(pid)).toBe(false);
    await expect(reapAntigravityProcessGroup(sidecar.pid)).resolves.toBeUndefined();
  }, 15_000);

  it('reaps a surviving descendant in the sidecar process group', async () => {
    const sidecar = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_DESCENDANT: '1' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(sidecar);
    const diagnostics: string[] = [];
    sidecar.onStderr((line) => diagnostics.push(line));
    let exits = 0;
    sidecar.onExit(() => {
      exits += 1;
    });

    await sidecar.start({ model: MODEL, systemPrompt: 'x' });
    await waitUntil(() => exits === 1);
    await waitUntil(() => diagnostics.some((line) => line.startsWith('fixture:descendant ')));
    const line = diagnostics.find((entry) => entry.startsWith('fixture:descendant '));
    const descendantPid = Number(line?.slice('fixture:descendant '.length) ?? '0');
    expect(descendantPid).toBeGreaterThan(0);
    expect(pidAlive(descendantPid)).toBe(true);

    await reapAntigravityProcessGroup(sidecar.pid);

    await waitUntil(() => !pidAlive(descendantPid));
    await expect(reapAntigravityProcessGroup(0)).rejects.toThrow();
  }, 15_000);

  it('cleans surviving group members when the leader has already exited', async () => {
    const sidecar = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_DESCENDANT: '1' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(sidecar);
    const diagnostics: string[] = [];
    sidecar.onStderr((line) => diagnostics.push(line));
    const leaderExited = new Promise<SidecarExit>((resolve) => sidecar.onExit(resolve));

    await sidecar.start({ model: MODEL, systemPrompt: 'x' });
    await waitUntil(() => diagnostics.some((line) => line.startsWith('fixture:descendant ')));
    const line = diagnostics.find((entry) => entry.startsWith('fixture:descendant '));
    const descendantPid = Number(line?.slice('fixture:descendant '.length) ?? '0');
    expect(descendantPid).toBeGreaterThan(0);
    expect(pidAlive(descendantPid)).toBe(true);

    await leaderExited; // the leader is already gone; the descendant holds the group open
    expect(pidAlive(sidecar.pid)).toBe(false);

    await expect(sidecar.close()).resolves.toBeUndefined();

    expect(pidAlive(descendantPid)).toBe(false);
  }, 15_000);

  it('rejects an over-limit prompt locally and keeps the session usable', async () => {
    const { sidecar, diagnostics } = await openStarted();

    await expect(
      sidecar.startTurn({
        turnId: 1,
        prompt: 'x'.repeat(1024 * 1024 + 64),
        onEvent: () => {},
      })
    ).rejects.toThrow('The Antigravity request is too large.');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(diagnostics.filter((line) => line.startsWith('fixture:turn '))).toEqual([]);

    expect((await runTurn(sidecar, 1, 'one')).terminal.status).toBe('completed');
    expect(diagnostics.filter((line) => line.startsWith('fixture:turn '))).toHaveLength(1);
  });

  it('rejects a missing and a non-directory working directory', () => {
    expect(() =>
      openAntigravitySidecar({
        cwd: join(tmpdir(), 'chatroom-antigravity-missing-cwd'),
        env: baseEnv(),
      })
    ).toThrow('The Antigravity working directory does not exist.');

    expect(() => openAntigravitySidecar({ cwd: FIXTURE_PATH, env: baseEnv() })).toThrow(
      'The Antigravity working directory is not a directory.'
    );
  });

  it('rejects a missing sidecar asset without touching the shipped file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatroom-antigravity-asset-'));
    try {
      expect(() => assertSidecarScript(join(dir, 'antigravity-sidecar.py'))).toThrow(
        'The Antigravity sidecar script is missing.'
      );
      expect(() => assertSidecarScript(dir)).toThrow('The Antigravity sidecar script is missing.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The shipped asset still satisfies the same guard `openAntigravitySidecar` uses.
    expect(() =>
      assertSidecarScript(fileURLToPath(new URL('./antigravity-sidecar.py', import.meta.url)))
    ).not.toThrow();
  });

  it('keeps the diagnostic tail bounded and reports only the newest stderr line', async () => {
    const { sidecar, diagnostics } = await openStarted({
      FAKE_TURN: 'stderr-tail',
      FAKE_STDERR_LINES: '12',
    });
    const exits: SidecarExit[] = [];
    sidecar.onExit((exit) => exits.push(exit));

    const { completion } = await sidecar.startTurn({
      turnId: 1,
      prompt: 'x',
      onEvent: () => {},
    });
    const terminal = await completion;

    expect(terminal).toMatchObject({
      status: 'process_exited',
      error: { kind: 'process_exit' },
      sessionUsable: false,
    });
    if (terminal.status !== 'process_exited') throw new Error('expected a process exit');
    const message = terminal.error.message;
    expect(message).toContain('fixture:tail 12');
    expect(message).not.toContain('fixture:tail 1 ');
    expect(message).not.toMatch(/[\r\n]/);
    expect(message.length).toBeLessThanOrEqual(1024);
    // The log channel keeps every line; only the diagnostic tail is bounded.
    expect(diagnostics.filter((line) => line.startsWith('fixture:tail '))).toHaveLength(12);
    await waitUntil(() => exits.length === 1);
  });

  it('replays an exit to a subscriber that attaches after the exit', async () => {
    const sidecar = openAntigravitySidecar({
      cwd: process.cwd(),
      env: baseEnv({ FAKE_START: 'exit' }),
      spawn: fixtureSpawn(),
    });
    openSidecars.push(sidecar);

    await expect(sidecar.start({ model: MODEL, systemPrompt: 'x' })).rejects.toThrow(
      'The Antigravity sidecar exited.'
    );

    const replayed: SidecarExit[] = [];
    sidecar.onExit((exit) => replayed.push(exit));
    await waitUntil(() => replayed.length === 1);
    expect(replayed[0]).toEqual({ code: 1, signal: null });
  });
});

describe('full cycle', () => {
  it('probes, starts, runs two turns and reaps the sidecar', async () => {
    const probe = await probeAntigravity({
      env: baseEnv({ FAKE_PROBE: 'installed', FAKE_VERSION: '0.1.24' }),
      spawn: fixtureSpawn(),
    });
    expect(probe).toEqual({ status: 'installed', version: '0.1.24' });

    const { sidecar, diagnostics } = await openStarted();
    await waitUntil(() => diagnostics.some((line) => line.includes('fixture:start ')));
    const sessionDir = sessionDirectory(diagnostics);
    const pid = sidecar.pid;

    const first = await runTurn(sidecar, 1, 'one');
    const second = await runTurn(sidecar, 2, 'two');
    expect(first.terminal).toEqual({ status: 'completed', turnId: 1, stopReason: 'UNSPECIFIED' });
    expect(second.terminal).toEqual({ status: 'completed', turnId: 2, stopReason: 'UNSPECIFIED' });

    await sidecar.close();

    expect(pidAlive(pid)).toBe(false);
    expect(existsSync(sessionDir)).toBe(false);
  });
});
