// The package is one factory of closures: every lifecycle rule shares the session's state.
// fallow-ignore-file complexity
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createLineFramer,
  describeRpcError,
  encodeRequest,
  MAX_STDERR_LINES,
  parseFrame,
  parseProbeOutput,
  PROTOCOL_VERSION,
  readAcceptedTurnId,
  readInterruptRequested,
  readNotification,
  readProtocolVersion,
  sanitizeDiagnosticLine,
  SidecarProtocolError,
  type JsonObject,
  type NotificationFrame,
  type ProbeResult,
  type ResponseFrame,
  type SidecarNotification,
  type TurnEvent,
  type TurnTerminal,
} from './protocol';

export type {
  ProbeResult,
  SidecarError,
  SidecarErrorKind,
  StopReason,
  TurnEvent,
  TurnTerminal,
  TurnUsage,
} from './protocol';

/** The process port a test substitutes; the same optional port the CLI agent services use. */
export type SpawnProcess = typeof nodeSpawn;

export type SidecarExit = { code: number | null; signal: NodeJS.Signals | null };

export type AntigravitySidecar = {
  readonly pid: number;
  start(config: { model: string; systemPrompt: string }): Promise<void>;
  startTurn(input: {
    turnId: number;
    prompt: string;
    onEvent(event: TurnEvent): void;
  }): Promise<{ completion: Promise<TurnTerminal> }>;
  interrupt(turnId: number): Promise<boolean>;
  onStderr(listener: (line: string) => void): () => void;
  onExit(listener: (exit: SidecarExit) => void): () => void;
  close(): Promise<void>;
};

const SUPPORTED_PLATFORMS: readonly string[] = ['darwin', 'linux'];
const INTERPRETER_FLAGS = ['-I', '-B', '-u'] as const;
const PROBE_TIMEOUT_MS = 5_000;
const START_TIMEOUT_MS = 15_000;
const RPC_TIMEOUT_MS = 5_000;
const TURN_DEADLINE_MS = 600_000;
const GRACEFUL_EXIT_MS = 2_000;
const TERM_EXIT_MS = 1_000;
const KILL_EXIT_MS = 1_000;
const GROUP_POLL_MS = 50;
const CLOSE_OBSERVE_MS = 1_000;
/**
 * How long a closed stdout waits for the child's exit observation before the close is
 * treated as a truncation fault.
 *
 * This is an ordering **margin, not a guarantee**. The verdict runs in the timers phase and
 * reads `child.exitCode`, which Node sets only once it has processed the child's exit, so a
 * stall of the parent's loop longer than this window can still fault a healthy exit; native
 * redelivery recovers that turn. It is wide enough for the ordering the sidecar produces and
 * short enough that a genuinely truncated stream stays a bounded fault.
 */
const STDOUT_CLOSE_GRACE_MS = 250;
const MAX_OUTSTANDING_REQUESTS = 4;
const MAX_PROBE_STDOUT_BYTES = 64 * 1024;
const MAX_UNPARSED_STDERR_CHARS = 16 * 1024;
const UNSUPPORTED_PLATFORM_MESSAGE = 'Antigravity is supported on macOS and Linux only.';

function sidecarScriptPath(): string {
  return fileURLToPath(new URL('./antigravity-sidecar.py', import.meta.url));
}

/** The sidecar asset ships beside this module; a missing asset is a Start failure. */
export function assertSidecarScript(path: string): void {
  try {
    if (!statSync(path).isFile()) throw new Error('missing');
  } catch {
    throw new Error('The Antigravity sidecar script is missing.');
  }
}

function isSupportedPlatform(): boolean {
  return SUPPORTED_PLATFORMS.includes(process.platform);
}

const NOT_EXECUTABLE_REASON = 'CHATROOM_ANTIGRAVITY_PYTHON does not point to an executable file.';

function resolveInterpreter(env: NodeJS.ProcessEnv): { command: string } | { error: string } {
  const override = env.CHATROOM_ANTIGRAVITY_PYTHON?.trim() ?? '';
  if (override.length === 0) return { command: 'python3' };
  if (!isAbsolute(override)) {
    return {
      error: 'CHATROOM_ANTIGRAVITY_PYTHON must be an absolute path to a Python 3.10+ executable.',
    };
  }
  try {
    if (!statSync(override).isFile()) return { error: NOT_EXECUTABLE_REASON };
    accessSync(override, constants.X_OK);
  } catch {
    return { error: NOT_EXECUTABLE_REASON };
  }
  return { command: override };
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ESRCH';
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function waitForGroupGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!groupAlive(pid)) return true;
    await delay(GROUP_POLL_MS);
  }
  return !groupAlive(pid);
}

export function probeAntigravity(options: {
  env: NodeJS.ProcessEnv;
  spawn?: SpawnProcess;
}): Promise<ProbeResult> {
  if (!isSupportedPlatform()) {
    return Promise.resolve({ status: 'unavailable', reason: UNSUPPORTED_PLATFORM_MESSAGE });
  }
  const interpreter = resolveInterpreter(options.env);
  if ('error' in interpreter)
    return Promise.resolve({ status: 'error', reason: interpreter.error });

  const env: NodeJS.ProcessEnv = { ...options.env };
  delete env.GEMINI_API_KEY;
  const spawnProcess = options.spawn ?? nodeSpawn;

  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let child: ChildProcess | undefined;
    let stdout = '';
    let overflow = false;

    const finish = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // The interpreter is already gone.
        }
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ status: 'error', reason: 'Antigravity detection timed out.' });
    }, PROBE_TIMEOUT_MS);

    try {
      child = spawnProcess(
        interpreter.command,
        [...INTERPRETER_FLAGS, sidecarScriptPath(), '--probe'],
        {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
    } catch {
      finish({
        status: 'error',
        reason: 'Antigravity detection could not start the Python interpreter.',
      });
      return;
    }

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish({
          status: 'unavailable',
          reason: 'Python 3 was not found. Install Python 3.10 or newer.',
        });
        return;
      }
      finish({
        status: 'error',
        reason: 'Antigravity detection could not run the Python interpreter.',
      });
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (overflow) return;
      stdout += chunk.toString('utf8');
      if (stdout.length > MAX_PROBE_STDOUT_BYTES) {
        overflow = true;
        stdout = '';
      }
    });
    child.stderr?.on('data', () => {
      // Probe diagnostics never reach the report.
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0) {
        finish({
          status: 'error',
          reason: `Antigravity detection failed (exit ${code ?? 'unknown'}).`,
        });
        return;
      }
      finish(
        parseProbeOutput(stdout) ?? {
          status: 'error',
          reason: 'Antigravity detection returned an unreadable result.',
        }
      );
    });
  });
}

export function openAntigravitySidecar(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  spawn?: SpawnProcess;
}): AntigravitySidecar {
  if (!isSupportedPlatform()) throw new Error(UNSUPPORTED_PLATFORM_MESSAGE);
  const interpreter = resolveInterpreter(options.env);
  if ('error' in interpreter) throw new Error(interpreter.error);

  let cwdStats: ReturnType<typeof statSync>;
  try {
    cwdStats = statSync(options.cwd);
  } catch {
    throw new Error('The Antigravity working directory does not exist.');
  }
  if (!cwdStats.isDirectory())
    throw new Error('The Antigravity working directory is not a directory.');

  const scriptPath = sidecarScriptPath();
  assertSidecarScript(scriptPath);

  const sessionDir = mkdtempSync(join(tmpdir(), 'chatroom-antigravity-'));
  let sessionDirRemoved = false;
  const removeSessionDir = (): void => {
    if (sessionDirRemoved) return;
    sessionDirRemoved = true;
    rmSync(sessionDir, { recursive: true, force: true });
  };

  const spawnProcess = options.spawn ?? nodeSpawn;
  const childEnv: NodeJS.ProcessEnv = { ...options.env };
  const secret = childEnv.GEMINI_API_KEY?.trim() ?? '';

  let child: ChildProcess;
  try {
    child = spawnProcess(interpreter.command, [...INTERPRETER_FLAGS, scriptPath], {
      cwd: options.cwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
      shell: false,
    });
  } catch {
    removeSessionDir();
    throw new Error('The Antigravity sidecar process could not be started.');
  }

  const stdoutCandidate = child.stdout;
  const stdinCandidate = child.stdin;
  const stderrCandidate = child.stderr;
  const childPid = child.pid;
  if (!stdoutCandidate || !stdinCandidate || !stderrCandidate || childPid === undefined) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Nothing was started.
    }
    removeSessionDir();
    throw new Error('The Antigravity sidecar process could not be started.');
  }
  const stdout = stdoutCandidate;
  const stdin = stdinCandidate;
  const stderr = stderrCandidate;
  const pid = childPid;

  type ActiveTurn = {
    turnId: number;
    onEvent(event: TurnEvent): void;
    resolve(terminal: TurnTerminal): void;
    deadline: NodeJS.Timeout | null;
  };

  const stderrListeners = new Set<(line: string) => void>();
  const exitListeners = new Set<(exit: SidecarExit) => void>();
  const exitWaiters = new Set<() => void>();
  const stderrTail: string[] = [];

  const frameQueue: string[] = [];
  let draining = false;
  let nextRequestId = 1;
  const pending = new Map<
    number,
    {
      method: string;
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  let started = false;
  let stopping = false;
  let failed = false;
  let exitObservation: SidecarExit | null = null;
  let lastSettledTurnId = 0;
  let activeTurn: ActiveTurn | null = null;
  let closePromise: Promise<void> | null = null;
  let stderrPartial = '';

  function tailSuffix(): string {
    const last = stderrTail[stderrTail.length - 1];
    return last === undefined ? '' : ` Last output: ${last}`;
  }

  function emitStderr(raw: string): void {
    const line = redactChildText(raw);
    if (line.length === 0) return;
    stderrTail.push(line);
    while (stderrTail.length > MAX_STDERR_LINES) stderrTail.shift();
    for (const listener of stderrListeners) {
      try {
        listener(line);
      } catch {
        // A subscriber must never break the transport.
      }
    }
  }

  /**
   * The design keeps the credential out of every forwarded string. `protocol.ts`
   * stays secret-free, so the binding — the only place the key is known — applies
   * it to child-supplied text before that text reaches a log line or a terminal.
   */
  function redactChildText(text: string): string {
    return sanitizeDiagnosticLine(text, secret);
  }

  /** Terminal text is child-supplied: bound and redact it before it leaves. */
  function redactTerminal(terminal: TurnTerminal): TurnTerminal {
    if (terminal.status === 'completed') return terminal;
    return {
      ...terminal,
      error: { ...terminal.error, message: redactChildText(terminal.error.message) },
    };
  }

  // frame decoding is serialized so a fast terminal cannot overtake a turn ACK
  function handleLine(line: string): void {
    frameQueue.push(line);
    // Frame handling faults the session from inside the drain; a throw there must
    // never surface as an unhandled rejection, which would terminate the daemon.
    void drainFrames().catch((error: unknown) => {
      faultSession(messageOf(error));
    });
  }

  async function drainFrames(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      for (;;) {
        const line = frameQueue.shift();
        if (line === undefined) break;
        if (failed) continue;
        await handleFrame(line);
      }
    } finally {
      draining = false;
    }
  }

  async function handleFrame(line: string): Promise<void> {
    let frame: ResponseFrame | NotificationFrame;
    try {
      frame = parseFrame(line);
    } catch (error) {
      faultSession(messageOf(error));
      return;
    }
    if ('id' in frame) {
      await handleResponse(frame);
      return;
    }
    handleNotification(frame);
  }

  async function handleResponse(frame: ResponseFrame): Promise<void> {
    const entry = pending.get(frame.id);
    if (entry === undefined) {
      if (frame.id < nextRequestId) return; // late reply to a retired request
      faultSession('Antigravity sidecar replied to an unknown request.');
      return;
    }
    pending.delete(frame.id);
    clearTimeout(entry.timer);
    if (frame.error) {
      entry.reject(new Error(redactChildText(describeRpcError(frame.error))));
      return;
    }
    entry.resolve(frame.result);
    if (entry.method === 'turn.start') await runAckBarrier();
  }

  async function runAckBarrier(): Promise<void> {
    stdout.pause();
    try {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    } finally {
      stdout.resume();
    }
  }

  function handleNotification(frame: NotificationFrame): void {
    let notification: SidecarNotification;
    try {
      notification = readNotification(frame);
    } catch (error) {
      faultSession(messageOf(error));
      return;
    }
    if (notification.kind === 'event') {
      dispatchEvent(notification.event);
      return;
    }
    settleTurn(redactTerminal(notification.terminal));
  }

  /** A frame for a turn that is not the active one is late (ignore) or unknown (fault). */
  function unknownTurnFault(turnId: number): void {
    if (turnId <= lastSettledTurnId) return; // duplicate or late frame for a retired turn
    faultSession('Antigravity sidecar reported an unknown turn.');
  }

  function dispatchEvent(event: TurnEvent): void {
    const turn = activeTurn;
    if (turn === null || turn.turnId !== event.turnId) {
      unknownTurnFault(event.turnId);
      return;
    }
    try {
      turn.onEvent(event);
    } catch {
      // A subscriber must never break the transport.
    }
  }

  function settleTurn(terminal: TurnTerminal): void {
    const turn = activeTurn;
    if (turn === null || turn.turnId !== terminal.turnId) {
      unknownTurnFault(terminal.turnId);
      return;
    }
    activeTurn = null;
    lastSettledTurnId = terminal.turnId;
    if (turn.deadline !== null) clearTimeout(turn.deadline);
    turn.resolve(terminal);
  }

  function messageOf(error: unknown): string {
    if (error instanceof SidecarProtocolError) return redactChildText(error.message);
    if (error instanceof Error) return redactChildText(error.message);
    return 'The Antigravity sidecar protocol failed.';
  }

  function writeLine(line: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!stdin.writable) {
        reject(new Error('Antigravity sidecar input is closed.'));
        return;
      }
      const cleanup = (): void => {
        stdin.off('error', onError);
        stdin.off('drain', onDrain);
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const onDrain = (): void => {
        cleanup();
        resolve();
      };
      stdin.once('error', onError);
      if (stdin.write(line)) {
        cleanup();
        resolve();
        return;
      }
      stdin.once('drain', onDrain);
    });
  }

  function request<T>(method: string, params: JsonObject, timeoutMs: number): Promise<T> {
    if (failed) return Promise.reject(new Error('The Antigravity sidecar is not running.'));
    if (stopping) return Promise.reject(new Error('The Antigravity session is stopping.'));
    if (pending.size >= MAX_OUTSTANDING_REQUESTS) {
      return Promise.reject(new Error('Too many Antigravity requests are outstanding.'));
    }
    const id = nextRequestId;
    let line: string;
    try {
      line = encodeRequest(id, method, params);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error('The Antigravity request is too large.')
      );
    }
    nextRequestId += 1;
    const answer = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The Antigravity sidecar did not answer in time.'));
        faultSession('Antigravity sidecar request timed out.');
      }, timeoutMs);
      pending.set(id, { method, resolve: (value) => resolve(value as T), reject, timer });
    });
    void writeLine(line).catch((error: Error) => {
      const entry = pending.get(id);
      if (entry !== undefined) {
        pending.delete(id);
        clearTimeout(entry.timer);
        entry.reject(new Error('Antigravity sidecar input is closed.'));
      }
      faultSession(messageOf(error));
    });
    return answer;
  }

  function rejectPending(message: string): void {
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
  }

  function handleExit(observed: SidecarExit): void {
    if (exitObservation !== null) return;
    const reported: SidecarExit = failed ? { code: 1, signal: null } : observed;
    exitObservation = reported;
    const turn = activeTurn;
    if (turn !== null) {
      settleTurn({
        status: 'process_exited',
        turnId: turn.turnId,
        error: {
          kind: 'process_exit',
          message: sanitizeDiagnosticLine(
            `The Antigravity sidecar exited (code ${reported.code ?? 'null'}, signal ${
              reported.signal ?? 'null'
            }).${tailSuffix()}`,
            secret
          ),
        },
        sessionUsable: false,
      });
    }
    rejectPending('The Antigravity sidecar exited.');
    for (const listener of exitListeners) {
      try {
        listener(reported);
      } catch {
        // A subscriber must never break teardown.
      }
    }
    for (const waiter of exitWaiters) waiter();
    exitWaiters.clear();
    removeSessionDir();
  }

  function faultSession(message: string): void {
    if (failed || exitObservation !== null) return;
    failed = true;
    const turn = activeTurn;
    if (turn !== null) {
      settleTurn({
        status: 'failed',
        turnId: turn.turnId,
        error: { kind: 'transport', message },
        sessionUsable: false,
      });
    }
    rejectPending(message);
    if (!stopping) {
      signalGroup(pid, 'SIGKILL');
      const fallback = setTimeout(() => {
        if (exitObservation === null) handleExit({ code: 1, signal: null });
      }, KILL_EXIT_MS);
      exitWaiters.add(() => {
        clearTimeout(fallback);
      });
    }
  }

  function waitForExit(timeoutMs: number): Promise<boolean> {
    if (exitObservation !== null) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const done = (): void => {
        exitWaiters.delete(done);
        clearTimeout(timer);
        resolve(true);
      };
      exitWaiters.add(done);
      const timer = setTimeout(() => {
        exitWaiters.delete(done);
        resolve(false);
      }, timeoutMs);
    });
  }

  const framer = createLineFramer({ onLine: handleLine, onFault: faultSession });
  stdout.on('data', (chunk: Buffer) => {
    framer.push(chunk);
  });
  stdout.on('close', () => {
    // A child that closes its stdout while still running has truncated the stream;
    // the design makes a truncated EOF a session fault rather than a silent hang.
    // An exiting child closes its pipes before the parent observes the exit, so the
    // truncation verdict waits one grace window: an exit that lands first keeps its
    // real result through `handleExit`, and only a child still running is a fault.
    // The window is a margin, not a guarantee: a parent-loop stall longer than
    // `STDOUT_CLOSE_GRACE_MS` can still fault a healthy exit, which native redelivery
    // recovers. There is no synchronous probe that separates a zombie from a live child.
    const verdict = setTimeout(() => {
      if (stopping || failed || exitObservation !== null) return;
      if (child.exitCode !== null || child.signalCode !== null) {
        handleExit({ code: child.exitCode, signal: child.signalCode });
        return;
      }
      faultSession('The Antigravity sidecar closed its output stream.');
    }, STDOUT_CLOSE_GRACE_MS);
    // The window only orders two observations of an exit this session already handles.
    verdict.unref();
  });
  stderr.on('data', (chunk: Buffer) => {
    stderrPartial += chunk.toString('utf8');
    for (;;) {
      const index = stderrPartial.indexOf('\n');
      if (index < 0) break;
      emitStderr(stderrPartial.slice(0, index));
      stderrPartial = stderrPartial.slice(index + 1);
    }
    if (stderrPartial.length > MAX_UNPARSED_STDERR_CHARS) {
      emitStderr(stderrPartial);
      stderrPartial = '';
    }
  });
  child.on('error', () => {
    // spawn/permission failures arrive here and then on 'close'.
  });
  child.on('close', (code, signal) => {
    handleExit({ code, signal });
  });

  async function start(config: { model: string; systemPrompt: string }): Promise<void> {
    if (started) throw new Error('The Antigravity session is already started.');
    if (stopping) throw new Error('The Antigravity session is stopping.');
    if (failed) throw new Error('The Antigravity sidecar is not running.');
    const model = typeof config.model === 'string' ? config.model.trim() : '';
    if (model.length === 0) throw new Error('Antigravity requires a model.');
    if (typeof config.systemPrompt !== 'string') {
      throw new Error('Antigravity requires system instructions.');
    }
    const result = await request<unknown>(
      'session.start',
      { protocolVersion: PROTOCOL_VERSION, model, systemPrompt: config.systemPrompt, sessionDir },
      START_TIMEOUT_MS
    );
    const protocolVersion = readProtocolVersion(result);
    if (protocolVersion !== PROTOCOL_VERSION) {
      throw new Error('The Antigravity sidecar speaks an unsupported protocol.');
    }
    started = true;
  }

  function startTurn(input: {
    turnId: number;
    prompt: string;
    onEvent(event: TurnEvent): void;
  }): Promise<{ completion: Promise<TurnTerminal> }> {
    if (stopping) return Promise.reject(new Error('The Antigravity session is stopping.'));
    if (!started) return Promise.reject(new Error('The Antigravity session is not started.'));
    if (failed) return Promise.reject(new Error('The Antigravity sidecar is not running.'));
    if (activeTurn !== null) return Promise.reject(new Error('The Antigravity session is busy.'));
    if (!Number.isSafeInteger(input.turnId) || input.turnId < 1) {
      return Promise.reject(new Error('Antigravity turn ids must be positive integers.'));
    }
    if (input.turnId <= lastSettledTurnId) {
      return Promise.reject(new Error('Antigravity turn ids must increase.'));
    }
    if (typeof input.prompt !== 'string') {
      return Promise.reject(new Error('Antigravity turns require a prompt.'));
    }

    let settle: (terminal: TurnTerminal) => void = () => {};
    const completion = new Promise<TurnTerminal>((resolve) => {
      settle = resolve;
    });
    const turn: ActiveTurn = {
      turnId: input.turnId,
      onEvent: input.onEvent,
      resolve: settle,
      deadline: null,
    };
    activeTurn = turn;

    return request<unknown>(
      'turn.start',
      { turnId: input.turnId, prompt: input.prompt },
      RPC_TIMEOUT_MS
    ).then(
      (result) => {
        try {
          const accepted = readAcceptedTurnId(result);
          if (accepted !== input.turnId) {
            throw new SidecarProtocolError('The Antigravity sidecar accepted an unexpected turn.');
          }
        } catch (error) {
          // A rejected acknowledgement is a protocol fault: settle this turn once and
          // close the sidecar. Leaving `activeTurn` set would reject every later turn
          // as "busy" and never settle this one.
          const message = messageOf(error);
          faultSession(message);
          throw new Error(message);
        }
        turn.deadline = setTimeout(() => {
          settleTurn({
            status: 'timed_out',
            turnId: turn.turnId,
            error: { kind: 'timeout', message: 'The Antigravity turn exceeded its deadline.' },
            sessionUsable: false,
          });
          faultSession('Antigravity turn deadline exceeded.');
        }, TURN_DEADLINE_MS);
        return { completion };
      },
      (error: Error) => {
        if (activeTurn === turn) activeTurn = null;
        throw error;
      }
    );
  }

  async function interrupt(turnId: number): Promise<boolean> {
    if (stopping || failed || !started) return false;
    if (!Number.isSafeInteger(turnId) || turnId < 1) return false;
    if (activeTurn !== null && activeTurn.turnId !== turnId) return false;
    const result = await request<unknown>('turn.interrupt', { turnId }, RPC_TIMEOUT_MS);
    return readInterruptRequested(result);
  }

  function onStderr(listener: (line: string) => void): () => void {
    stderrListeners.add(listener);
    return () => {
      stderrListeners.delete(listener);
    };
  }

  function onExit(listener: (exit: SidecarExit) => void): () => void {
    exitListeners.add(listener);
    if (exitObservation !== null) {
      const replay = exitObservation;
      setImmediate(() => {
        try {
          listener(replay);
        } catch {
          // A subscriber must never break teardown.
        }
      });
    }
    return () => {
      exitListeners.delete(listener);
    };
  }

  function close(): Promise<void> {
    if (closePromise !== null) return closePromise;
    closePromise = (async (): Promise<void> => {
      stopping = true;
      const turn = activeTurn;
      if (turn !== null) {
        settleTurn({
          status: 'aborted',
          turnId: turn.turnId,
          error: { kind: 'cancelled', message: 'The Antigravity session was stopped.' },
          sessionUsable: false,
        });
      }
      // Graceful window: only a live, healthy leader can honour `session.shutdown`.
      if (exitObservation === null && !failed) {
        if (started && stdin.writable) {
          const id = nextRequestId;
          nextRequestId += 1;
          try {
            await writeLine(encodeRequest(id, 'session.shutdown', {}));
          } catch {
            // The process is already going away; the group ladder below applies.
          }
        }
        await waitForExit(GRACEFUL_EXIT_MS);
      }
      // Group ladder driven by group liveness: the SDK's runtime child can outlive
      // the leader that owned this group, so a leader exit proves nothing.
      if (groupAlive(pid)) {
        signalGroup(pid, 'SIGTERM');
        if (!(await waitForGroupGone(pid, TERM_EXIT_MS))) {
          signalGroup(pid, 'SIGKILL');
          await waitForGroupGone(pid, KILL_EXIT_MS);
        }
      }
      if (exitObservation === null) await waitForExit(CLOSE_OBSERVE_MS);
      const groupGone = !groupAlive(pid);
      removeSessionDir();
      stdin.destroy();
      stdout.destroy();
      stderr.destroy();
      if (!groupGone) {
        throw new Error(`The Antigravity process group did not exit.${tailSuffix()}`);
      }
    })();
    return closePromise;
  }

  return { pid, start, startTurn, interrupt, onStderr, onExit, close };
}

export async function reapAntigravityProcessGroup(pid: number): Promise<void> {
  if (!isSupportedPlatform()) throw new Error(UNSUPPORTED_PLATFORM_MESSAGE);
  if (!Number.isSafeInteger(pid) || pid < 2) {
    throw new Error('The Antigravity process group id is invalid.');
  }
  if (!groupAlive(pid)) return;
  signalGroup(pid, 'SIGTERM');
  if (await waitForGroupGone(pid, TERM_EXIT_MS)) return;
  signalGroup(pid, 'SIGKILL');
  if (await waitForGroupGone(pid, KILL_EXIT_MS)) return;
  throw new Error('The Antigravity process group could not be stopped.');
}
