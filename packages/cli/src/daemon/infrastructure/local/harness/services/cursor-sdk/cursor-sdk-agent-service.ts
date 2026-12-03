/**
 * CursorSdkAgentService — concrete RemoteAgentService using @cursor/sdk.
 *
 * @see ../HARNESS_GUIDE.md — end-to-end guide for implementing a new harness
 *
 * Spawns a local Cursor agent via Agent.create + agent.send, streams SDKMessage
 * events through CursorSdkStreamAdapter, and uses a lightweight keeper child
 * process so PID-based lifecycle management in the daemon continues to work.
 *
 * NOTE: @cursor/sdk@1.0.28 imports `node:sqlite` at load time and dynamically
 * imports `@connectrpc/connect-node` for agent streams. The CLI bin wrapper
 * (`node-launch.js`) enables `--experimental-sqlite` before startup. SDK import
 * is deferred via loadSdk() so load failures hide the harness instead of
 * crashing the daemon.
 */

import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Type-only import — no runtime effect, safe even if native deps fail to load.
import type * as CursorSdkModule from '@cursor/sdk';
import { Effect } from 'effect';

import { resolveCursorSdkSpawnModelSelection } from './cursor-models.js';
import { fetchCursorSdkModelCatalog } from './cursor-sdk-model-catalog.js';
import {
  formatCursorSdkError,
  formatCursorSdkLoadError,
  getBundledCursorSdkVersion,
  importBundledCursorSdk,
} from './cursor-sdk-package.js';
import { closeCursorAgentOnFailure } from './cursor-sdk-session-cleanup.js';
import { CursorSdkStreamAdapter } from './cursor-sdk-stream-adapter.js';
import { createHarnessActivityEmitter } from '../../../../../services/service-interfaces.js';
import { buildAgentLogPrefix, formatAgentLogLine } from '../agent-log-format.js';
import { BaseCLIAgentService, type CLIAgentServiceDeps } from '../base-cli-agent-service.js';
import { DetectionResult } from '../detection-result.js';
import {
  reportObservation,
  type DeliveryObservedCallback,
  type SpawnContext,
  type SpawnOptions,
  type SpawnResult,
  type VersionInfo,
  type SystemPromptObservation,
} from '../remote-agent-service.js';
import { requireHarnessModel } from '../require-harness-model.js';
import { tapProcessStreamWrites } from '../tap-process-stream-writes.js';
import { turnCompletionFromError, type TurnCompletionResult } from '../turn-completion.js';
import { wireNativeStreamAdapter } from '../wire-native-stream-adapter.js';
import { withTimeout } from '../with-timeout.js';

type Run = CursorSdkModule.Run;
type SDKAgent = CursorSdkModule.SDKAgent;
type LoadedCursorSdk = typeof CursorSdkModule;

// ─── Constants ─────────────────────────────────────────────────────────────────

/**
 * Injected at the top of every system prompt to prevent the Cursor agent from
 * spawning internal subagents. Cursor's backend defaults to fast-routing and
 * may spawn subagents (explore, generalPurpose, etc.) which use a different
 * model and ignore the parent agent's instructions.
 */
const NO_SUBAGENT_DIRECTIVE = 'NEVER spawn subagents. Follow the chatroom instructions strictly.';

// ─── Lazy SDK loader ───────────────────────────────────────────────────────────
// Defer @cursor/sdk import until first use so SDK load failures are caught at
// call sites (isInstalled / spawn / listModels) rather than at daemon startup.

let _sdkCache: LoadedCursorSdk | undefined;
let _sdkLoadError: unknown;

async function loadSdk(): Promise<LoadedCursorSdk> {
  if (_sdkCache) return _sdkCache;
  if (_sdkLoadError) throw _sdkLoadError;
  try {
    // Load @cursor/sdk from this chatroom-cli install only (never a hoisted global copy).
    _sdkCache = await importBundledCursorSdk();
    return _sdkCache;
  } catch (err) {
    _sdkLoadError = err;
    throw err;
  }
}

export type CursorSdkAgentServiceDeps = CLIAgentServiceDeps;

const CURSOR_SDK_COMMAND = 'cursor-sdk';
const AGENT_CREATE_TIMEOUT_MS = 60_000;
const SEND_TIMEOUT_MS = 60_000;
const RUN_WAIT_TIMEOUT_MS = 3_600_000;
const RUN_CANCEL_TIMEOUT_MS = 5_000;

let cachedSdkPackageVersion: string | undefined;

function getSdkPackageVersion(): string {
  if (cachedSdkPackageVersion) return cachedSdkPackageVersion;
  cachedSdkPackageVersion = getBundledCursorSdkVersion();
  return cachedSdkPackageVersion;
}

/** One issued turn with its optional accepted-delivery observer. Single pending entry, as before. */
interface QueuedTurn {
  readonly prompt: string;
  readonly onDeliveryObserved?: DeliveryObservedCallback | undefined;
}

interface SdkSession {
  agent: SDKAgent;
  run?: Run | undefined;
  keeper: ChildProcess;
  aborted: boolean;
  agentClosed: boolean;
  agentName: string;
  model?: string | undefined;
  workingDir: string;
  /** System prompt prepended to the first injected turn when deferInitialTurn is set. */
  storedSystemPrompt?: string | undefined;
  /** This launch's system-observation sink, from its spawn options. */
  systemObserver?: ((observation: SystemPromptObservation) => void) | undefined;
  /** True once this launch positively observed the system text it applied. */
  systemObserved?: boolean | undefined;
  /** Resolves when resumeTurn delivers the next prompt. */
  resumeResolve?: ((turn: QueuedTurn) => void) | undefined;
  /** Resolves when stop() aborts while waiting for resume. */
  abortResolve?: (() => void) | undefined;
  /** Queued when resumeTurn runs before waitForResumeOrAbort registers a resolver. */
  pendingResumeTurn?: QueuedTurn | undefined;
}

function buildAgentName(context: SpawnContext): string {
  return `${context.role}@${context.chatroomId.slice(-6)}`;
}

function waitForResumeOrAbort(session: SdkSession): Promise<QueuedTurn | null> {
  if (session.aborted) return Promise.resolve(null);

  const queued = session.pendingResumeTurn;
  if (queued !== undefined) {
    session.pendingResumeTurn = undefined;
    return Promise.resolve(queued);
  }

  return Promise.race([
    new Promise<QueuedTurn>((resolve) => {
      session.resumeResolve = (turn) => {
        session.resumeResolve = undefined;
        session.abortResolve = undefined;
        resolve(turn);
      };
    }),
    new Promise<null>((resolve) => {
      session.abortResolve = () => {
        session.resumeResolve = undefined;
        session.abortResolve = undefined;
        resolve(null);
      };
    }),
  ]);
}

function buildLocalAgentOptions(cwd: string) {
  return {
    cwd,
    settingSources: [],
    enableAgentRetries: true,
  };
}

function writeSpawnError(
  logPrefix: string,
  err: unknown,
  emitLogLine?: (line: string) => void
): void {
  const line = formatAgentLogLine(logPrefix, 'spawn-error', formatCursorSdkError(err));
  if (emitLogLine) emitLogLine(line);
  else console.error(`[${new Date().toISOString()}] ${logPrefix} spawn-error]`, err);
}

export class CursorSdkAgentService extends BaseCLIAgentService {
  readonly id = 'cursor-sdk';
  readonly displayName = 'Cursor (SDK)';
  readonly command = CURSOR_SDK_COMMAND;

  private readonly sessions = new Map<number, SdkSession>();

  constructor(deps?: Partial<CursorSdkAgentServiceDeps>) {
    super(deps);
  }

  async isInstalled(): Promise<boolean> {
    if (!process.env.CURSOR_API_KEY?.trim()) return false;
    // Verify package integrity before exposing the harness. Failures hide the
    // harness rather than crashing the daemon.
    try {
      await loadSdk();
      return true;
    } catch (err) {
      console.warn(`[cursor-sdk] unavailable: ${formatCursorSdkLoadError(err)}`);
      return false;
    }
  }

  /**
   * Override the base-class CLI binary detection (which checks for a `cursor-sdk`
   * binary in PATH — there is none). Instead we gate on CURSOR_API_KEY presence
   * and a successful SDK native-module load, matching isInstalled() behaviour.
   */
  public override detectInstallationEffect(): Effect.Effect<DetectionResult, never> {
    return Effect.promise(async () => {
      const installed = await this.isInstalled();
      return installed ? DetectionResult.Installed() : DetectionResult.NotInstalled();
    });
  }

  async getVersion(): Promise<VersionInfo | null> {
    const match = getSdkPackageVersion().match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!match) return null;
    return {
      version: `${match[1]}.${match[2]}.${match[3]}`,
      major: parseInt(match[1], 10),
    };
  }

  async listModels(): Promise<string[]> {
    return fetchCursorSdkModelCatalog();
  }

  async resumeTurn(
    pid: number,
    prompt: string,
    onDeliveryObserved?: DeliveryObservedCallback
  ): Promise<void> {
    const session = this.sessions.get(pid);
    if (!session) {
      throw new Error(`No cursor-sdk session for pid=${pid}`);
    }
    const turn: QueuedTurn = { prompt, onDeliveryObserved };
    if (session.resumeResolve) {
      const resolve = session.resumeResolve;
      session.resumeResolve = undefined;
      session.abortResolve = undefined;
      resolve(turn);
      return;
    }
    session.pendingResumeTurn = turn;
  }

  override async stop(pid: number): Promise<void> {
    const session = this.sessions.get(pid);
    if (session) {
      session.aborted = true;
      session.abortResolve?.();
      const run = session.run;
      if (run?.supports('cancel')) {
        try {
          await withTimeout(run.cancel(), RUN_CANCEL_TIMEOUT_MS, 'run.cancel');
        } catch (err) {
          console.warn(
            `[cursor-sdk] run.cancel for pid=${pid} failed:`,
            err instanceof Error ? err.message : err
          );
        }
      }
      if (!session.agentClosed) {
        try {
          session.agent.close();
          session.agentClosed = true;
        } catch {
          // Best-effort cleanup
        }
      }
      this.sessions.delete(pid);
    }
    await super.stop(pid);
  }

  private spawnKeeper(workingDir: string): ChildProcess {
    const keeper = this.deps.spawn(process.execPath, ['-e', 'setInterval(()=>{},2147483647)'], {
      cwd: workingDir,
      stdio: 'ignore',
      shell: false,
      detached: true,
    });

    if (!keeper.pid) {
      keeper.kill();
      throw new Error('Failed to spawn cursor-sdk keeper process');
    }

    return keeper;
  }

  private startRunningSession(args: {
    pid: number;
    keeper: ChildProcess;
    agent: SDKAgent;
    context: SpawnContext;
    agentName: string;
    model?: string | undefined;
    workingDir: string;
    initialPrompt: string;
    forceFirstTurn: boolean;
    deferInitialTurn?: boolean | undefined;
    storedSystemPrompt?: string | undefined;
    onSystemPromptObserved?: ((observation: SystemPromptObservation) => void) | undefined;
  }): SpawnResult {
    const {
      pid,
      keeper,
      agent,
      context,
      agentName,
      model,
      workingDir,
      initialPrompt,
      forceFirstTurn,
      deferInitialTurn = false,
      storedSystemPrompt,
      onSystemPromptObserved,
    } = args;

    const entry = this.registerProcess(pid, context);
    const activityEmitter = createHarnessActivityEmitter();
    const logPrefix = buildAgentLogPrefix('cursor-sdk', context);

    const session: SdkSession = {
      agent,
      keeper,
      aborted: false,
      agentClosed: false,
      agentName,
      model,
      workingDir,
      storedSystemPrompt,
      systemObserver: onSystemPromptObserved,
    };
    this.sessions.set(pid, session);

    const exitCallbacks: ((info: {
      code: number | null;
      signal: string | null;
      context: SpawnContext;
    }) => void)[] = [];
    const outputCallbacks: (() => void)[] = [];
    const agentEndCallbacks: (() => void)[] = [];
    const logLineCallbacks: ((line: string) => void)[] = [];
    const assistantTextCallbacks: ((text: string) => void)[] = [];
    const turnResultCallbacks: ((result: TurnCompletionResult) => void)[] = [];
    const emitLogLine = (line: string) => {
      for (const cb of logLineCallbacks) cb(line);
    };

    const finishExit = (code: number | null, signal: string | null) => {
      this.sessions.delete(pid);
      this.deleteProcess(pid);
      for (const cb of exitCallbacks) {
        cb({ code, signal, context });
      }
    };

    this.runTurnLoop({
      pid,
      agent,
      session,
      context,
      entry,
      logPrefix,
      initialPrompt,
      forceFirstTurn,
      deferInitialTurn,
      finishExit,
      outputCallbacks,
      agentEndCallbacks,
      assistantTextCallbacks,
      turnResultCallbacks,
      emitLogLine,
      activityEmitter,
    });

    return {
      pid,
      harnessSessionId: agent.agentId,
      onExit: (cb) => {
        exitCallbacks.push(cb);
      },
      onOutput: (cb) => {
        outputCallbacks.push(cb);
      },
      onAgentEnd: (cb) => {
        agentEndCallbacks.push(cb);
      },
      onTurnResult: (cb) => {
        turnResultCallbacks.push(cb);
      },
      onLogLine: (cb) => {
        logLineCallbacks.push(cb);
      },
      onAssistantText: (cb) => {
        assistantTextCallbacks.push(cb);
      },
      activityEmitter,
    };
  }

  private runTurnLoop(args: {
    pid: number;
    agent: SDKAgent;
    session: SdkSession;
    context: SpawnContext;
    entry: { lastOutputAt: number };
    logPrefix: string;
    initialPrompt: string;
    forceFirstTurn: boolean;
    deferInitialTurn?: boolean | undefined;
    finishExit: (code: number | null, signal: string | null) => void;
    outputCallbacks: (() => void)[];
    agentEndCallbacks: (() => void)[];
    assistantTextCallbacks: ((text: string) => void)[];
    turnResultCallbacks: ((result: TurnCompletionResult) => void)[];
    emitLogLine: (line: string) => void;
    activityEmitter: ReturnType<typeof createHarnessActivityEmitter>;
  }): void {
    const {
      agent,
      session,
      logPrefix,
      initialPrompt,
      forceFirstTurn,
      deferInitialTurn = false,
      finishExit,
      entry,
      outputCallbacks,
      agentEndCallbacks,
      assistantTextCallbacks,
      turnResultCallbacks,
      emitLogLine,
      activityEmitter,
    } = args;

    let exited = false;

    void (async () => {
      let exitCode: number | null = 0;
      let exitSignal: string | null = null;
      let nextPrompt: string | null = deferInitialTurn ? null : initialPrompt;
      // Cursor always composes the segment into the non-deferred first prompt (the directive alone
      // when the chatroom system prompt is blank).
      let systemSegmentOnThisTurn = !deferInitialTurn;
      let onDeliveryObserved: DeliveryObservedCallback | undefined;
      let isFirstTurn = forceFirstTurn;
      let activeAdapter: CursorSdkStreamAdapter | undefined;
      let prependSystemOnNextResume = deferInitialTurn;
      const storedSystemPrompt = session.storedSystemPrompt;

      try {
        while (!session.aborted) {
          try {
            if (nextPrompt === null) {
              const deferredTurn = await waitForResumeOrAbort(session);
              if (deferredTurn === null || session.aborted) {
                if (session.aborted) {
                  exitCode = 1;
                  exitSignal = 'SIGTERM';
                }
                break;
              }
              onDeliveryObserved = deferredTurn.onDeliveryObserved;
              systemSegmentOnThisTurn = prependSystemOnNextResume && Boolean(storedSystemPrompt);
              nextPrompt =
                systemSegmentOnThisTurn && storedSystemPrompt
                  ? `${storedSystemPrompt}\n\n${deferredTurn.prompt}`
                  : deferredTurn.prompt;
              prependSystemOnNextResume = false;
              if (deferInitialTurn) {
                isFirstTurn = true;
              }
            }

            const notifyHarnessOutput = () => {
              entry.lastOutputAt = Date.now();
              activityEmitter.emit({
                kind: 'transport',
                source: 'cursor-sdk.process-stream',
                at: Date.now(),
              });
              for (const cb of outputCallbacks) cb();
            };
            activityEmitter.beginTurn();
            const restoreStreamTap = tapProcessStreamWrites(notifyHarnessOutput);

            try {
              // Reassigned after send() resolves; the onDelta closure reads it, and
              // withTimeout does not abort the underlying promise, so a timed-out send
              // must no-op via optional chaining rather than write through a live adapter.
              // eslint-disable-next-line prefer-const -- closure-captured deferred assignment
              let adapter: CursorSdkStreamAdapter | undefined;
              activeAdapter = adapter;
              const turnPrompt = nextPrompt;
              const dispatchedAt = Date.now();
              const run = await withTimeout(
                agent.send(nextPrompt, {
                  local: { force: isFirstTurn },
                  idempotencyKey: randomUUID(),
                  onDelta: ({ update }) => {
                    adapter?.handleInteractionDelta(update);
                  },
                }),
                SEND_TIMEOUT_MS,
                'agent.send'
              );
              session.run = run;
              isFirstTurn = false;

              // `agent.send` resolved: the prompt was accepted, not merely queued.
              if (systemSegmentOnThisTurn && session.systemObserved !== true) {
                session.systemObserved = true;
                reportObservation(session.systemObserver, {
                  observedAt: dispatchedAt,
                  body: {
                    kind: 'inline_system',
                    text: storedSystemPrompt ?? NO_SUBAGENT_DIRECTIVE,
                  },
                });
              }
              reportObservation(onDeliveryObserved, {
                text: turnPrompt,
                observedAt: dispatchedAt,
              });

              adapter = new CursorSdkStreamAdapter(logPrefix, emitLogLine, activityEmitter);
              activeAdapter = adapter;
              wireNativeStreamAdapter({
                adapter,
                assistantTextCallbacks,
                outputCallbacks,
                agentEndCallbacks,
                turnResultCallbacks,
                entry,
              });

              try {
                for await (const message of run.stream()) {
                  if (session.aborted) break;
                  adapter.handleMessage(message);
                }
              } catch (streamErr) {
                exitCode = 1;
                adapter.completeTurn(turnCompletionFromError(streamErr, 'cursor-sdk.stream'));
                writeSpawnError(logPrefix, streamErr, emitLogLine);
                break;
              }

              if (session.aborted) {
                exitCode = 1;
                exitSignal = 'SIGTERM';
                break;
              }

              let result;
              try {
                result = await withTimeout(run.wait(), RUN_WAIT_TIMEOUT_MS, 'run.wait');
              } catch (waitErr) {
                exitCode = 1;
                adapter.completeTurn(turnCompletionFromError(waitErr, 'cursor-sdk.run.wait'));
                writeSpawnError(logPrefix, waitErr, emitLogLine);
                break;
              }

              adapter.flushPendingOutput();

              if (result.status === 'error') {
                exitCode = 2;
                const detail =
                  typeof result.result === 'string' && result.result.trim().length > 0
                    ? result.result.trim()
                    : `no error detail from SDK (run ${result.id})`;
                const runErrorLine = formatAgentLogLine(
                  logPrefix,
                  'run-error',
                  `run ${result.id} failed: ${detail}`
                );
                emitLogLine(runErrorLine);
                adapter.completeTurn({
                  status: 'failed',
                  source: 'cursor-sdk.run.wait',
                  error: detail,
                });
                break;
              }

              adapter.completeTurn({ status: 'completed', source: 'cursor-sdk.run.wait' });
              adapter.finish();

              nextPrompt = null;
              onDeliveryObserved = undefined;
              systemSegmentOnThisTurn = false;
            } finally {
              restoreStreamTap();
            }
          } catch (turnErr) {
            exitCode = 1;
            activeAdapter?.completeTurn(turnCompletionFromError(turnErr, 'cursor-sdk.turn'));
            writeSpawnError(logPrefix, turnErr, emitLogLine);
            break;
          }
        }
      } catch (err) {
        exitCode = 1;
        writeSpawnError(logPrefix, err, emitLogLine);
      } finally {
        if (exited) return;
        exited = true;

        closeCursorAgentOnFailure(agent, session, exitCode);

        try {
          session.keeper.kill();
        } catch {
          // May already be dead
        }

        finishExit(exitCode, exitSignal);
      }
    })().catch((err) => {
      writeSpawnError(logPrefix, err, emitLogLine);
      if (exited) return;
      exited = true;
      closeCursorAgentOnFailure(agent, session, 1, true);
      try {
        session.keeper.kill();
      } catch {
        // May already be dead
      }
      finishExit(1, null);
    });
  }

  async spawn(options: SpawnOptions): Promise<SpawnResult> {
    this.assertNotBreakoutWorkingDir(options.workingDir);
    const apiKey = process.env.CURSOR_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('CURSOR_API_KEY is not set');
    }

    const deferInitialTurn = options.deferInitialTurn ?? false;
    const keeper = this.spawnKeeper(options.workingDir);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- spawnKeeper validates pid
    const pid = keeper.pid!;
    const context = options.context;
    const logPrefix = buildAgentLogPrefix('cursor-sdk', context);
    const agentName = buildAgentName(context);
    const model = requireHarnessModel(options.model, 'cursor-sdk spawn');
    const modelSelection = resolveCursorSdkSpawnModelSelection(model);
    const systemPrompt = options.systemPrompt
      ? `${NO_SUBAGENT_DIRECTIVE}\n\n${options.systemPrompt}`
      : NO_SUBAGENT_DIRECTIVE;
    const fullPrompt = deferInitialTurn ? '' : `${systemPrompt}\n\n${options.prompt}`;

    let agent: SDKAgent;
    try {
      const { Agent } = await loadSdk();
      agent = await withTimeout(
        Agent.create({
          apiKey,
          name: agentName,
          model: modelSelection,
          local: buildLocalAgentOptions(options.workingDir),
        }),
        AGENT_CREATE_TIMEOUT_MS,
        'Agent.create'
      );
    } catch (err) {
      writeSpawnError(logPrefix, err);
      keeper.kill();
      this.deleteProcess(pid);
      throw err;
    }

    return this.startRunningSession({
      pid,
      keeper,
      agent,
      context,
      agentName,
      model,
      workingDir: options.workingDir,
      initialPrompt: fullPrompt,
      forceFirstTurn: !deferInitialTurn,
      deferInitialTurn,
      storedSystemPrompt: systemPrompt,
      onSystemPromptObserved: options.onSystemPromptObserved,
    });
  }
}
