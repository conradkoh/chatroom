/**
 * AntigravitySdkAgentService — RemoteAgentService for Google's Antigravity SDK.
 *
 * The SDK is Python-only, so this service drives `@workspace/antigravity-bridge`:
 * one detached Python sidecar per role session speaks newline-delimited JSON-RPC
 * over stdio, owns the SDK conversation, and streams text/thought/tool/terminal
 * events back. The sidecar PID is the tracked PID, so daemon stop, orphan
 * recovery and restart behave like every other native harness.
 *
 * Detection, version and model discovery are offline: the probe only imports the
 * installed wheel. No Python, network, credential or model call is needed.
 *
 * @see ../HARNESS_GUIDE.md — end-to-end guide for implementing a new harness
 */

import { randomUUID } from 'node:crypto';

import {
  openAntigravitySidecar,
  probeAntigravity,
  reapAntigravityProcessGroup,
  type AntigravitySidecar,
  type ProbeResult,
  type SidecarError,
  type SidecarExit,
  type TurnEvent,
  type TurnTerminal,
  type TurnUsage,
} from '@workspace/antigravity-bridge';
import { Effect } from 'effect';

import {
  classifyProviderErrorMessage,
  providerUnavailableAgentEndReason,
} from '../../../../../domain/usecase/classify-provider-error.js';
import {
  createHarnessActivityEmitter,
  trackChildPid,
  type HarnessActivityEmitter,
  untrackChildPid,
} from '../../../../../services/service-interfaces.js';
import { buildAgentLogPrefix, formatAgentLogLine } from '../agent-log-format.js';
import { BaseCLIAgentService, type CLIAgentServiceDeps } from '../base-cli-agent-service.js';
import { DetectionResult } from '../detection-result.js';
import { NativeStreamAdapterBase } from '../native-stream-adapter-base.js';
import type {
  SpawnContext,
  SpawnOptions,
  SpawnResult,
  VersionInfo,
} from '../remote-agent-service.js';
import { requireHarnessModel } from '../require-harness-model.js';
import type { TurnCompletionResult } from '../turn-completion.js';
import { wireNativeStreamAdapter } from '../wire-native-stream-adapter.js';

const HARNESS_ID = 'antigravity-sdk';
const DISPLAY_NAME = 'Antigravity (SDK)';
/** Executable label only; the real interpreter is the binding's env contract. */
const DEFAULT_INTERPRETER = 'python3';
/** The SDK's one documented text model, kept bare end to end. */
const ANTIGRAVITY_MODELS: readonly string[] = ['gemini-4-hydrogen'];
const MISSING_KEY_MESSAGE =
  'Antigravity SDK requires GEMINI_API_KEY. Set it in the environment that starts the Chatroom daemon and restart the daemon.';
const PREFIXED_MODEL_MESSAGE =
  'Antigravity models are bare SDK ids; drop the provider prefix and any variant suffix';
const MAX_DIAGNOSTIC_CHARS = 500;

/** Logged token usage, in wire-to-log order. */
const USAGE_FIELDS = [
  ['promptTokens', 'promptTokens'],
  ['cachedPromptTokens', 'cachedPromptTokens'],
  ['candidateTokens', 'candidateTokens'],
  ['thoughtTokens', 'thoughtTokens'],
  ['totalTokens', 'totalTokens'],
  ['serviceTier', 'serviceTier'],
] as const satisfies readonly (readonly [keyof TurnUsage, string])[];

export type AntigravitySdkAgentServiceDeps = CLIAgentServiceDeps & {
  /** Environment the probe and sidecar inherit (tests substitute a fake). */
  env?: NodeJS.ProcessEnv | undefined;
  /** Orphan-journal hooks; the daemon's own POSIX tracker by default. */
  orphanTracker?: { track(pid: number): void; untrack(pid: number): void } | undefined;
};

type AgentExitInfo = { code: number | null; signal: string | null; context: SpawnContext };

interface AntigravitySession {
  sidecar: AntigravitySidecar;
  context: SpawnContext;
  logPrefix: string;
  model: string;
  entry: { lastOutputAt: number };
  activityEmitter: HarnessActivityEmitter;
  exitCallbacks: ((info: AgentExitInfo) => void)[];
  outputCallbacks: (() => void)[];
  agentEndCallbacks: (() => void)[];
  logLineCallbacks: ((line: string) => void)[];
  assistantTextCallbacks: ((text: string) => void)[];
  turnResultCallbacks: ((result: TurnCompletionResult) => void)[];
  /** No new turn may start once stop has begun. */
  closing: boolean;
  /** A turn is claimed (initial turn or an in-flight ACK) but may not be visible yet. */
  reserved: boolean;
  nextTurnId: number;
  /** Present from claim until the terminal is published. */
  turn: { turnId: number } | undefined;
  /** Settles after the active turn published its terminal; awaited before onExit. */
  pendingTurn: Promise<void> | undefined;
  exitObservation: SidecarExit | null;
}

function emitLogLine(session: AntigravitySession, line: string): void {
  for (const cb of session.logLineCallbacks) cb(line);
}

function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const line = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const bounded =
    line.length > MAX_DIAGNOSTIC_CHARS ? `${line.slice(0, MAX_DIAGNOSTIC_CHARS)}…` : line;
  return bounded.length > 0 ? bounded : 'unknown error';
}

function describeStartFailure(error: unknown): string {
  return `The Antigravity session could not start: ${describeError(error)}`;
}

function parseSdkVersion(version: string): VersionInfo | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return null;
  return {
    version: `${match[1]}.${match[2]}.${match[3]}`,
    major: Number.parseInt(match[1] ?? '0', 10),
  };
}

function toDetectionResult(result: ProbeResult): DetectionResult {
  if (result.status === 'installed') return DetectionResult.Installed();
  if (result.status === 'unavailable') return DetectionResult.NotInstalled();
  return DetectionResult.DetectionError(result.reason, 1);
}

/** Reject provider-prefixed/variant syntax before anything is forked. */
function requireAntigravityModel(model: string | undefined): string {
  const resolved = requireHarnessModel(model, `${HARNESS_ID} spawn`);
  if (/[/:]/.test(resolved)) throw new Error(PREFIXED_MODEL_MESSAGE);
  return resolved;
}

/**
 * The provider-unavailable category for a failed turn, or null.
 * Quota stop reasons and HTTP 429 are definite; anything else needs a recognized
 * message phrase. Validation and budget failures are never capacity.
 */
// fallow-ignore-next-line complexity
function providerReason(error: SidecarError): string | null {
  if (error.kind === 'quota') return 'provider_quota';
  if (error.httpStatus === 429) return 'provider_rate_limit';
  if (error.kind === 'validation' || error.kind === 'budget') return null;
  const classification = classifyProviderErrorMessage(error.message);
  return classification === null ? null : providerUnavailableAgentEndReason(classification.reason);
}

/** Bounded, actionable failure text. The binding redacts the credential from child text. */
function describeTurnFailure(error: SidecarError, model: string): string {
  switch (error.kind) {
    case 'validation':
      return `Antigravity rejected the request for model "${model}": ${error.message}`;
    case 'connection':
      return `Antigravity could not reach the model provider: ${error.message}`;
    case 'execution':
      return `Antigravity turn failed: ${error.message}`;
    default:
      return error.message;
  }
}

/** Maps the private sidecar events onto the shared native log/activity contract. */
class AntigravitySdkStreamAdapter extends NativeStreamAdapterBase {
  private textBuffer = '';
  private thinkingBuffer = '';

  constructor(
    logPrefix: string,
    emitLogLineCb: (line: string) => void,
    activityEmitter: HarnessActivityEmitter
  ) {
    super(logPrefix, emitLogLineCb, activityEmitter);
  }

  // fallow-ignore-next-line complexity
  handleEvent(event: TurnEvent): void {
    this.notifyOutput(`${HARNESS_ID}.${event.type}`);
    switch (event.type) {
      case 'text':
        this.notifyProgress(`${HARNESS_ID}.text`);
        this.appendText(event.delta);
        return;
      case 'thought':
        this.notifyProgress(`${HARNESS_ID}.thought`);
        this.appendThinking(event.delta);
        return;
      case 'toolCall':
        this.notifyProgress(`${HARNESS_ID}.tool-call`);
        this.notifyWaiting(`${HARNESS_ID}.tool-call`);
        this.flushText();
        this.flushThinking();
        this.writeLine(formatAgentLogLine(this.logPrefix, `tool: ${event.name}`));
        return;
      case 'usage':
        this.writeUsage(event.usage);
        return;
      default:
        return;
    }
  }

  /**
   * Publishes the one terminal result. The caller clears turn ownership first, so
   * the completion callbacks can never be blocked by the turn that produced them.
   */
  // fallow-ignore-next-line complexity
  settle(terminal: TurnTerminal, model: string): void {
    this.flushText(true);
    this.flushThinking(true);
    const source = `${HARNESS_ID}.turn.${terminal.status}`;
    switch (terminal.status) {
      case 'completed':
        this.notifyWaiting(source);
        this.completeTurn({ status: 'completed', source });
        return;
      case 'aborted':
      case 'timed_out':
      case 'process_exited':
        this.notifyFailure(source);
        this.writeLine(formatAgentLogLine(this.logPrefix, 'run-error', terminal.error.message));
        this.completeTurn({ status: terminal.status, source, error: terminal.error.message });
        return;
      case 'failed': {
        const message = describeTurnFailure(terminal.error, model);
        const category = providerReason(terminal.error);
        this.notifyFailure(source);
        this.writeLine(formatAgentLogLine(this.logPrefix, 'run-error', message));
        if (category !== null) {
          // Observation only: the manager's `agent.providerUnavailable` fact is gated to
          // `codex-sdk` (`maybeEmitProviderUnavailable`), so this line is local log
          // evidence of the design's provider category, not a room-visible status.
          this.writeLine(formatAgentLogLine(this.logPrefix, 'agent_end', `reason: ${category}`));
        }
        this.completeTurn({ status: 'failed', source, error: message });
        return;
      }
      default:
        return;
    }
  }

  /** Flush buffered prose after the terminal result has been recorded. */
  finish(): void {
    this.flushText(true);
    this.flushThinking(true);
  }

  private appendText(delta: string): void {
    this.flushThinking();
    this.textBuffer += delta;
    this.assistantTextCapture.captureAssistantText(delta);
    if (this.textBuffer.includes('\n')) this.flushText();
  }

  private appendThinking(delta: string): void {
    this.flushText();
    this.thinkingBuffer += delta;
    if (this.thinkingBuffer.includes('\n')) this.flushThinking();
  }

  private flushText(all = false): void {
    this.textBuffer = this.flushBuffer(this.textBuffer, 'text', all);
  }

  private flushThinking(all = false): void {
    this.thinkingBuffer = this.flushBuffer(this.thinkingBuffer, 'thinking', all);
  }

  /**
   * Emit whole lines from a prose buffer and return what must stay buffered.
   * `all` is set once the turn is over, so the trailing partial line is logged
   * instead of being held for a continuation that will never arrive.
   */
  private flushBuffer(buffer: string, kind: string, all: boolean): string {
    if (buffer === '') return buffer;
    const segments = buffer.split('\n');
    const partial = this.takePartial(buffer, segments, all);
    this.writeWholeLines(segments, kind);
    return partial;
  }

  /** The trailing segment, unless it is a complete line or the turn is over. */
  private takePartial(buffer: string, segments: string[], all: boolean): string {
    if (all || buffer.endsWith('\n')) return '';
    return segments.pop() ?? '';
  }

  private writeWholeLines(segments: readonly string[], kind: string): void {
    for (const line of segments) {
      if (line.length === 0) continue;
      this.writeLine(formatAgentLogLine(this.logPrefix, kind, line));
    }
  }

  /** Usage stays local to the terminal turn; it is never a capability field. */
  private writeUsage(usage: TurnUsage): void {
    const parts = USAGE_FIELDS.flatMap(([key, label]) => {
      const value = usage[key];
      return value === undefined ? [] : [`${label}=${String(value)}`];
    });
    if (parts.length === 0) return;
    this.writeLine(formatAgentLogLine(this.logPrefix, 'usage', parts.join(' ')));
  }
}

export class AntigravitySdkAgentService extends BaseCLIAgentService {
  readonly id = HARNESS_ID;
  // Interface-required members consumed by the daemon/registry via RemoteAgentService.
  // fallow-ignore-next-line unused-class-member
  readonly displayName = DISPLAY_NAME;
  readonly command = DEFAULT_INTERPRETER;

  private readonly sessions = new Map<number, AntigravitySession>();
  private readonly envOverride: NodeJS.ProcessEnv | undefined;
  private readonly orphanTracker: { track(pid: number): void; untrack(pid: number): void };
  private inFlightProbe: Promise<ProbeResult> | null = null;

  constructor(deps?: Partial<AntigravitySdkAgentServiceDeps>) {
    super(deps);
    this.envOverride = deps?.env;
    this.orphanTracker = deps?.orphanTracker ?? { track: trackChildPid, untrack: untrackChildPid };
  }

  async isInstalled(): Promise<boolean> {
    const result = await this.probe();
    return result.status === 'installed';
  }

  // fallow-ignore-next-line unused-class-member
  async getVersion(): Promise<VersionInfo | null> {
    const result = await this.probe();
    return result.status === 'installed' ? parseSdkVersion(result.version) : null;
  }

  /** A deterministic CLI-side list; discovery is gated on isInstalled() by its callers. */
  async listModels(): Promise<string[]> {
    return [...ANTIGRAVITY_MODELS];
  }

  override async detectInstallation(): Promise<DetectionResult> {
    return toDetectionResult(await this.probe());
  }

  /**
   * The base class probes `command` on PATH. Antigravity is an SDK wheel behind a
   * Python interpreter, so every detection entrypoint shares the wheel probe.
   */
  // fallow-ignore-next-line unused-class-member
  override detectInstallationEffect(): Effect.Effect<DetectionResult, never> {
    return Effect.promise(() => this.detectInstallation());
  }

  // fallow-ignore-next-line unused-class-member
  async spawn(options: SpawnOptions): Promise<SpawnResult> {
    this.assertNotBreakoutWorkingDir(options.workingDir);
    const model = requireAntigravityModel(options.model);
    const env = this.sidecarEnv(options.resolvedConvexUrl);
    // Refuse before forking: a missing key is a Start failure, not a failed turn.
    if ((env.GEMINI_API_KEY?.trim() ?? '').length === 0) throw new Error(MISSING_KEY_MESSAGE);

    const session = this.createSession(options, model, env);
    await this.startSession(session, options.systemPrompt);
    if (options.deferInitialTurn !== true) this.scheduleInitialTurn(session, options.prompt);
    return this.buildSpawnResult(session);
  }

  /** Fork the sidecar and register the session + PID before anything is awaited. */
  private createSession(
    options: SpawnOptions,
    model: string,
    env: NodeJS.ProcessEnv
  ): AntigravitySession {
    const sidecar = openAntigravitySidecar({
      cwd: options.workingDir,
      env,
      spawn: this.deps.spawn,
    });
    const pid = sidecar.pid;
    const context = options.context;
    const session: AntigravitySession = {
      sidecar,
      context,
      logPrefix: buildAgentLogPrefix(HARNESS_ID, context),
      model,
      entry: this.registerProcess(pid, context),
      activityEmitter: createHarnessActivityEmitter(),
      exitCallbacks: [],
      outputCallbacks: [],
      agentEndCallbacks: [],
      logLineCallbacks: [],
      assistantTextCallbacks: [],
      turnResultCallbacks: [],
      closing: false,
      reserved: false,
      nextTurnId: 1,
      turn: undefined,
      pendingTurn: undefined,
      exitObservation: null,
    };
    this.sessions.set(pid, session);
    this.orphanTracker.track(pid);
    return session;
  }

  /** Handshake; a failed start leaves no session, no tracked PID and no process group. */
  private async startSession(session: AntigravitySession, systemPrompt: string): Promise<void> {
    const pid = session.sidecar.pid;
    const disposers = [
      session.sidecar.onStderr((line) => {
        emitLogLine(session, formatAgentLogLine(session.logPrefix, 'stderr', line));
      }),
      session.sidecar.onExit((exit) => this.handleSidecarExit(session, exit)),
    ];
    try {
      await session.sidecar.start({ model: session.model, systemPrompt });
    } catch (error) {
      for (const dispose of disposers) dispose();
      const message = describeStartFailure(error);
      this.writeSpawnError(session, message);
      await session.sidecar.close().catch(() => undefined);
      this.sessions.delete(pid);
      this.deleteProcess(pid);
      await this.reapGroup(pid);
      throw new Error(message);
    }
  }

  private scheduleInitialTurn(session: AntigravitySession, prompt: string): void {
    // Reserve before returning so an early resume cannot overtake the initial turn.
    session.reserved = true;
    setImmediate(() => {
      session.reserved = false;
      void this.runTurn(session, prompt).catch((error: unknown) => {
        this.writeSpawnError(session, describeError(error));
      });
    });
  }

  private buildSpawnResult(session: AntigravitySession): SpawnResult {
    return {
      pid: session.sidecar.pid,
      // Delivery correlation only. The SDK conversation id is not a Chatroom identity
      // and is unavailable before the first message, so it is never reported.
      harnessSessionId: randomUUID(),
      activityEmitter: session.activityEmitter,
      onExit: (cb) => {
        session.exitCallbacks.push(cb);
        const observed = session.exitObservation;
        if (observed !== null) {
          setImmediate(() => {
            cb({ code: observed.code, signal: observed.signal, context: session.context });
          });
        }
      },
      onOutput: (cb) => {
        session.outputCallbacks.push(cb);
      },
      onLogLine: (cb) => {
        session.logLineCallbacks.push(cb);
      },
      onAgentEnd: (cb) => {
        session.agentEndCallbacks.push(cb);
      },
      onTurnResult: (cb) => {
        session.turnResultCallbacks.push(cb);
      },
      onAssistantText: (cb) => {
        session.assistantTextCallbacks.push(cb);
      },
    };
  }

  /**
   * Starts one injected turn. Resolves after the sidecar ACK (never after
   * generation), rejects while a turn is active, and never queues.
   */
  // fallow-ignore-next-line unused-class-member complexity
  async resumeTurn(pid: number, prompt: string): Promise<void> {
    const session = this.sessions.get(pid);
    if (!session) throw new Error(`No ${HARNESS_ID} session for pid=${pid}`);
    if (session.closing) throw new Error('The Antigravity session is stopping.');
    if (session.reserved || session.turn !== undefined) {
      throw new Error('The Antigravity session is busy.');
    }
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new Error('An Antigravity turn requires a prompt.');
    }
    // Claim synchronously, before any await, so two resumes cannot both start.
    session.reserved = true;
    try {
      await this.runTurn(session, prompt);
    } finally {
      session.reserved = false;
    }
  }

  /**
   * Idempotent stop: one stored close promise in the binding drives the graceful
   * window and the SIGTERM → SIGKILL group ladder; the base class is the fallback
   * when teardown cannot be confirmed.
   */
  override async stop(pid: number): Promise<void> {
    const session = this.sessions.get(pid);
    if (session === undefined) {
      await this.reapGroup(pid);
      await super.stop(pid);
      return;
    }
    session.closing = true;
    try {
      await session.sidecar.close();
    } catch (error) {
      // Keep the orphan record: the existing manager fallback owns escalation.
      console.warn(`[${HARNESS_ID}] graceful stop failed for pid=${pid}: ${describeError(error)}`);
    }
    this.sessions.delete(pid);
    this.deleteProcess(pid);
    await super.stop(pid);
  }

  private probe(): Promise<ProbeResult> {
    const inFlight = this.inFlightProbe;
    if (inFlight !== null) return inFlight;
    const probe = probeAntigravity({ env: this.probeEnv(), spawn: this.deps.spawn });
    this.inFlightProbe = probe;
    const clear = (): void => {
      if (this.inFlightProbe === probe) this.inFlightProbe = null;
    };
    void probe.then(clear, clear);
    return probe;
  }

  private probeEnv(): NodeJS.ProcessEnv {
    return { ...process.env, ...this.envOverride };
  }

  private sidecarEnv(resolvedConvexUrl: string): NodeJS.ProcessEnv {
    return { ...this.agentSpawnEnv(resolvedConvexUrl), ...this.envOverride };
  }

  private async runTurn(session: AntigravitySession, prompt: string): Promise<void> {
    if (session.closing) throw new Error('The Antigravity session is stopping.');
    const turnId = session.nextTurnId;
    session.nextTurnId += 1;
    const adapter = new AntigravitySdkStreamAdapter(
      session.logPrefix,
      (line) => emitLogLine(session, line),
      session.activityEmitter
    );
    wireNativeStreamAdapter({
      adapter,
      assistantTextCallbacks: session.assistantTextCallbacks,
      turnResultCallbacks: session.turnResultCallbacks,
      outputCallbacks: session.outputCallbacks,
      agentEndCallbacks: session.agentEndCallbacks,
      entry: session.entry,
    });
    session.activityEmitter.beginTurn();
    session.turn = { turnId };

    let accepted: { completion: Promise<TurnTerminal> };
    try {
      accepted = await session.sidecar.startTurn({
        turnId,
        prompt,
        onEvent: (event) => adapter.handleEvent(event),
      });
    } catch (error) {
      // Pre-ACK rejection: the turn never ran, so nothing was delivered. The caller's
      // rejection path (`resumeTurnForSlot`, then the native injector) owns the
      // redelivery decision; publishing a terminal here would report the same
      // undelivered turn twice.
      session.turn = undefined;
      throw error;
    }

    session.pendingTurn = this.finishTurn(session, adapter, turnId, accepted.completion);
  }

  private async finishTurn(
    session: AntigravitySession,
    adapter: AntigravitySdkStreamAdapter,
    turnId: number,
    completion: Promise<TurnTerminal>
  ): Promise<void> {
    let terminal: TurnTerminal;
    try {
      terminal = await completion;
    } catch {
      terminal = {
        status: 'failed',
        turnId,
        error: {
          kind: 'transport',
          message: 'The Antigravity sidecar reported an unexpected turn failure.',
        },
        sessionUsable: false,
      };
    }
    // Release ownership before publishing, so a settle that races stop or exit
    // cannot block the next resume.
    session.turn = undefined;
    adapter.settle(terminal, session.model);
    adapter.finish();
    // A broken connection or execution that left the SDK non-idle closes the session;
    // quota/auth/model/budget failures keep it available for native recovery.
    if (terminal.status !== 'completed' && !terminal.sessionUsable) {
      await session.sidecar.close().catch(() => undefined);
    }
  }

  private handleSidecarExit(session: AntigravitySession, exit: SidecarExit): void {
    void (async () => {
      // Let the active turn publish its terminal first: the manager must see the
      // typed completion before it reconciles the exit.
      await session.pendingTurn?.catch(() => undefined);
      if (session.exitObservation !== null) return;
      session.exitObservation = exit;
      const pid = session.sidecar.pid;
      this.sessions.delete(pid);
      this.deleteProcess(pid);
      for (const cb of session.exitCallbacks) {
        cb({ code: exit.code, signal: exit.signal, context: session.context });
      }
      await this.reapGroup(pid);
    })();
  }

  /** Bounded group teardown; the orphan record survives an unconfirmed exit. */
  private async reapGroup(pid: number): Promise<void> {
    try {
      await reapAntigravityProcessGroup(pid);
    } catch (error) {
      console.warn(`[${HARNESS_ID}] process group ${pid} did not exit: ${describeError(error)}`);
      return;
    }
    this.orphanTracker.untrack(pid);
  }

  private writeSpawnError(session: AntigravitySession, message: string): void {
    if (session.logLineCallbacks.length === 0) {
      console.error(`[${new Date().toISOString()}] ${session.logPrefix} spawn-error] ${message}`);
      return;
    }
    emitLogLine(session, formatAgentLogLine(session.logPrefix, 'spawn-error', message));
  }
}
