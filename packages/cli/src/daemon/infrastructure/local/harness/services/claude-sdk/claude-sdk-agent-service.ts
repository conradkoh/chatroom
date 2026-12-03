/**
 * ClaudeSdkAgentService — concrete RemoteAgentService using @anthropic-ai/claude-agent-sdk.
 *
 * @see ../HARNESS_GUIDE.md — end-to-end guide for implementing a new harness
 *
 * Spawns an in-process Claude Code agent via query(), streams SDKMessage events
 * through ClaudeSdkStreamAdapter, and uses a lightweight keeper child process so
 * PID-based lifecycle management in the daemon continues to work.
 */

import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import type { EffortLevel, Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { Effect } from 'effect';

import { decodeClaudeVariant } from './claude-models.js';
import {
  formatClaudeSdkLoadError,
  getBundledClaudeSdkVersion,
  importBundledClaudeSdk,
  resolvePathToClaudeCodeExecutable,
} from './claude-sdk-package.js';
import { ClaudeSdkStreamAdapter } from './claude-sdk-stream-adapter.js';
import {
  createHarnessActivityEmitter,
  type HarnessActivityEmitter,
} from '../../../../../services/service-interfaces.js';
import { assertBreakoutHarnessCredential } from '../../../breakout/breakout-exec-env.js';
import {
  getInstalledBreakoutExecTargets,
  type BreakoutExecTarget,
  type BreakoutExecTargetResolver,
} from '../../../breakout/breakout-exec-target.js';
import { createDockerCli, type DockerCli } from '../../../breakout/docker-cli.js';
import { createDockerExecClaudeSpawner } from '../../../breakout/docker-exec-launcher.js';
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
  type HarnessSessionIdUpdatedInfo,
  type SystemPromptObservation,
} from '../remote-agent-service.js';
import { requireHarnessModel } from '../require-harness-model.js';
import { turnCompletionFromError, type TurnCompletionResult } from '../turn-completion.js';
import { wireNativeStreamAdapter } from '../wire-native-stream-adapter.js';
import { withTimeout } from '../with-timeout.js';

type LoadedClaudeSdk = Awaited<ReturnType<typeof importBundledClaudeSdk>>;

const CLAUDE_SDK_COMMAND = 'claude-sdk';
const DEFAULT_MAX_TURNS = 200;
const DEFAULT_EFFORT: EffortLevel = 'medium';
const TURN_TIMEOUT_MS = 3_600_000;

function decodeClaudeSdkModel(model: string): {
  model?: string | undefined;
  effort?: EffortLevel | undefined;
} {
  const variant = decodeClaudeVariant(requireHarnessModel(model, 'claude-sdk'));
  return { model: variant?.model, effort: variant?.effort };
}

let _sdkCache: LoadedClaudeSdk | undefined;
let _sdkLoadError: unknown;

/** @internal Test-only reset for module-level SDK load cache. */
export function resetClaudeSdkModuleCacheForTests(): void {
  _sdkCache = undefined;
  _sdkLoadError = undefined;
}

async function loadSdk(): Promise<LoadedClaudeSdk> {
  if (_sdkCache) return _sdkCache;
  if (_sdkLoadError) throw _sdkLoadError;
  try {
    _sdkCache = await importBundledClaudeSdk();
    return _sdkCache;
  } catch (err) {
    _sdkLoadError = err;
    throw err;
  }
}

export type ClaudeSdkAgentServiceDeps = CLIAgentServiceDeps & {
  /** Present only in the daemon composition root; tests pass a fake resolver. */
  breakoutTargets?: BreakoutExecTargetResolver | undefined;
  /** Docker port for `spawnClaudeCodeProcess`; defaults to the real adapter. */
  breakoutDocker?: DockerCli | undefined;
};

let cachedSdkPackageVersion: string | undefined;

function getSdkPackageVersion(): string {
  if (cachedSdkPackageVersion) return cachedSdkPackageVersion;
  cachedSdkPackageVersion = getBundledClaudeSdkVersion();
  return cachedSdkPackageVersion;
}

/** One issued turn with its optional accepted-delivery observer. Single pending entry, as before. */
interface QueuedTurn {
  readonly prompt: string;
  readonly onDeliveryObserved?: DeliveryObservedCallback | undefined;
}

interface SdkSession {
  keeper: ChildProcess;
  aborted: boolean;
  activeQuery?: Query | undefined;
  sessionId?: string | undefined;
  resumeOnFirstQuery?: boolean | undefined;
  storedSystemPrompt?: string | undefined;
  resumeResolve?: ((turn: QueuedTurn) => void) | undefined;
  abortResolve?: (() => void) | undefined;
  pendingResumeTurn?: QueuedTurn | undefined;
  /** This launch's system-observation sink, from its spawn options. */
  systemObserver?: ((observation: SystemPromptObservation) => void) | undefined;
  /** True once this launch positively observed the system text it applied. */
  systemObserved?: boolean | undefined;
  /** Set for a breakout room: the Claude child runs inside its container. */
  breakoutTarget?: BreakoutExecTarget | null | undefined;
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

function writeSpawnError(
  logPrefix: string,
  err: unknown,
  emitLogLine?: (line: string) => void
): void {
  const line = formatAgentLogLine(logPrefix, 'spawn-error', formatClaudeSdkLoadError(err));
  if (emitLogLine) emitLogLine(line);
  else console.error(`[${new Date().toISOString()}] ${logPrefix} spawn-error]`, err);
}

/**
 * Report the first streamed message's acceptance: the SDK's own proof that it accepted this query.
 * The `system`/`init` event is the usual first message and the canonical trigger. At most one system
 * observation per launch, and one delivery per accepted query; both carry the dispatch time.
 */
function reportQueryAccepted(args: {
  /** True once this query already reported; a later stream event must not report again. */
  alreadyReported: boolean;
  sdkSession: SdkSession;
  suppliedSystemPrompt: string | undefined;
  turnPrompt: string;
  onDeliveryObserved: DeliveryObservedCallback | undefined;
  dispatchedAt: number;
}): void {
  if (args.alreadyReported) return;
  const { sdkSession, suppliedSystemPrompt, turnPrompt, onDeliveryObserved, dispatchedAt } = args;
  if (suppliedSystemPrompt !== undefined && sdkSession.systemObserved !== true) {
    sdkSession.systemObserved = true;
    reportObservation(sdkSession.systemObserver, {
      observedAt: dispatchedAt,
      body: { kind: 'dedicated_system', text: suppliedSystemPrompt },
    });
  }
  reportObservation(onDeliveryObserved, { text: turnPrompt, observedAt: dispatchedAt });
}

// fallow-ignore-next-line complexity
function notifyResumableSessionId(
  message: SDKMessage,
  session: SdkSession,
  correlationId: string,
  callbacks: ((info: HarnessSessionIdUpdatedInfo) => void)[]
): void {
  if (!('session_id' in message) || typeof message.session_id !== 'string') {
    return;
  }
  const resumableId = message.session_id;
  const previousResumableId = session.sessionId;
  if (previousResumableId === resumableId) {
    return;
  }
  session.sessionId = resumableId;
  const info: HarnessSessionIdUpdatedInfo = {
    correlationId,
    resumableId,
    source: previousResumableId ? 'provider_rotated' : 'provider_allocated',
    ...(previousResumableId ? { previousResumableId } : {}),
  };
  for (const cb of callbacks) {
    cb(info);
  }
}

export class ClaudeSdkAgentService extends BaseCLIAgentService {
  readonly id = 'claude-sdk';
  readonly displayName = 'Claude (SDK)';
  readonly command = CLAUDE_SDK_COMMAND;

  private readonly sessions = new Map<number, SdkSession>();
  private readonly breakoutTargets: BreakoutExecTargetResolver | undefined;
  private breakoutDocker: DockerCli | undefined;

  constructor(deps?: Partial<ClaudeSdkAgentServiceDeps>) {
    super(deps);
    this.breakoutTargets = deps?.breakoutTargets;
    this.breakoutDocker = deps?.breakoutDocker;
  }

  private getBreakoutDocker(): DockerCli {
    this.breakoutDocker ??= createDockerCli();
    return this.breakoutDocker;
  }

  /** Host rooms resolve to null before any I/O (a path check), so their spawn path is unchanged. */
  private async resolveBreakoutTarget(
    chatroomId: string,
    workingDir: string
  ): Promise<BreakoutExecTarget | null> {
    const resolver = this.breakoutTargets ?? getInstalledBreakoutExecTargets();
    if (!resolver) return null;
    return resolver.resolve(chatroomId, workingDir);
  }

  /** The room a turn runs in, refused before provisioning when its credential is missing. */
  private async resolveRoomTarget(options: SpawnOptions): Promise<BreakoutExecTarget | null> {
    const target = await this.resolveBreakoutTarget(options.context.chatroomId, options.workingDir);
    // A credential-less machine must not pull the room image before it is refused.
    if (target) assertBreakoutHarnessCredential(target.credentials, 'claude-sdk');
    return target;
  }

  async isInstalled(): Promise<boolean> {
    try {
      await loadSdk();
      await resolvePathToClaudeCodeExecutable();
      return true;
    } catch (err) {
      console.warn(`[claude-sdk] unavailable: ${formatClaudeSdkLoadError(err)}`);
      return false;
    }
  }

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
    // The Claude SDK exposes no model enumeration API. The server catalog overlay supplies models.
    return [];
  }

  async resumeTurn(
    pid: number,
    prompt: string,
    onDeliveryObserved?: DeliveryObservedCallback
  ): Promise<void> {
    const session = this.sessions.get(pid);
    if (!session) {
      throw new Error(`No claude-sdk session for pid=${pid}`);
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

  // fallow-ignore-next-line complexity
  override async stop(pid: number): Promise<void> {
    const session = this.sessions.get(pid);
    if (session) {
      session.aborted = true;
      session.abortResolve?.();
      try {
        await withTimeout(
          session.activeQuery
            ? session.activeQuery.interrupt().then(() => undefined)
            : Promise.resolve(undefined),
          5_000,
          'interrupt'
        );
      } catch (err) {
        console.warn(
          `[claude-sdk] interrupt for pid=${pid} failed:`,
          err instanceof Error ? err.message : err
        );
      }
      try {
        session.keeper.kill();
      } catch {
        // May already be dead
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
      throw new Error('Failed to spawn claude-sdk keeper process');
    }

    return keeper;
  }

  private startRunningSession(args: {
    pid: number;
    keeper: ChildProcess;
    context: SpawnContext;
    workingDir: string;
    model?: string | undefined;
    effort?: EffortLevel | undefined;
    initialPrompt: string;
    deferInitialTurn?: boolean | undefined;
    storedSystemPrompt?: string | undefined;
    executablePath: string;
    resumedProviderSessionId?: string | undefined;
    breakoutTarget?: BreakoutExecTarget | null | undefined;
    onSystemPromptObserved?: ((observation: SystemPromptObservation) => void) | undefined;
  }): SpawnResult {
    const {
      pid,
      keeper,
      context,
      workingDir,
      model,
      effort,
      initialPrompt,
      deferInitialTurn = false,
      storedSystemPrompt,
      executablePath,
      resumedProviderSessionId,
      breakoutTarget,
      onSystemPromptObserved,
    } = args;

    const entry = this.registerProcess(pid, context);
    const activityEmitter = createHarnessActivityEmitter();
    const logPrefix = buildAgentLogPrefix('claude-sdk', context);

    const sdkSession: SdkSession = {
      keeper,
      aborted: false,
      storedSystemPrompt,
      breakoutTarget,
      systemObserver: onSystemPromptObserved,
      ...(resumedProviderSessionId
        ? { sessionId: resumedProviderSessionId, resumeOnFirstQuery: true }
        : {}),
    };
    this.sessions.set(pid, sdkSession);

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
    const sessionIdUpdatedCallbacks: ((info: HarnessSessionIdUpdatedInfo) => void)[] = [];
    const emitLogLine = (line: string) => {
      for (const cb of logLineCallbacks) cb(line);
    };
    /**
     * Claude's SDK only reveals a real session ID as a side effect of the first
     * turn's stream — but native harnesses defer that first turn. Synthesize a
     * stable per-spawn correlation UUID for delivery gating; provider session IDs
     * are reported separately via onHarnessSessionIdUpdated for daemon-memory resume.
     */
    const harnessSessionId = randomUUID();

    const finishExit = (code: number | null, signal: string | null) => {
      sdkSession.activeQuery = undefined;
      this.sessions.delete(pid);
      this.deleteProcess(pid);
      for (const cb of exitCallbacks) {
        cb({ code, signal, context });
      }
    };

    this.runTurnLoop({
      sdkSession,
      correlationId: harnessSessionId,
      sessionIdUpdatedCallbacks,
      entry,
      logPrefix,
      workingDir,
      model,
      effort,
      executablePath,
      initialPrompt,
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
      harnessSessionId,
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
      onHarnessSessionIdUpdated: (cb) => {
        sessionIdUpdatedCallbacks.push(cb);
        if (resumedProviderSessionId) {
          cb({
            correlationId: harnessSessionId,
            resumableId: resumedProviderSessionId,
            source: 'provider_allocated',
          });
        }
      },
      activityEmitter,
    };
  }

  // fallow-ignore-next-line complexity
  private runTurnLoop(args: {
    sdkSession: SdkSession;
    correlationId: string;
    sessionIdUpdatedCallbacks: ((info: HarnessSessionIdUpdatedInfo) => void)[];
    entry: { lastOutputAt: number };
    logPrefix: string;
    workingDir: string;
    model?: string | undefined;
    effort?: EffortLevel | undefined;
    executablePath: string;
    initialPrompt: string;
    deferInitialTurn?: boolean | undefined;
    finishExit: (code: number | null, signal: string | null) => void;
    outputCallbacks: (() => void)[];
    agentEndCallbacks: (() => void)[];
    assistantTextCallbacks: ((text: string) => void)[];
    turnResultCallbacks: ((result: TurnCompletionResult) => void)[];
    emitLogLine: (line: string) => void;
    activityEmitter: HarnessActivityEmitter;
  }): void {
    const {
      sdkSession,
      correlationId,
      sessionIdUpdatedCallbacks,
      logPrefix,
      workingDir,
      model,
      effort,
      executablePath,
      initialPrompt,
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

    void this.executeTurnLoop({
      sdkSession,
      correlationId,
      sessionIdUpdatedCallbacks,
      logPrefix,
      workingDir,
      model,
      effort,
      executablePath,
      initialPrompt,
      deferInitialTurn,
      finishExit,
      entry,
      outputCallbacks,
      agentEndCallbacks,
      assistantTextCallbacks,
      turnResultCallbacks,
      emitLogLine,
      activityEmitter,
      isExited: () => exited,
      markExited: () => {
        exited = true;
      },
    }).catch((err) => {
      writeSpawnError(logPrefix, err, emitLogLine);
      if (exited) return;
      exited = true;
      try {
        sdkSession.keeper.kill();
      } catch {
        // May already be dead
      }
      finishExit(1, null);
    });
  }

  // fallow-ignore-next-line complexity
  private async executeTurnLoop(args: {
    sdkSession: SdkSession;
    correlationId: string;
    sessionIdUpdatedCallbacks: ((info: HarnessSessionIdUpdatedInfo) => void)[];
    logPrefix: string;
    workingDir: string;
    model?: string | undefined;
    effort?: EffortLevel | undefined;
    executablePath: string;
    initialPrompt: string;
    deferInitialTurn: boolean;
    finishExit: (code: number | null, signal: string | null) => void;
    entry: { lastOutputAt: number };
    outputCallbacks: (() => void)[];
    agentEndCallbacks: (() => void)[];
    assistantTextCallbacks: ((text: string) => void)[];
    turnResultCallbacks: ((result: TurnCompletionResult) => void)[];
    emitLogLine: (line: string) => void;
    activityEmitter: HarnessActivityEmitter;
    isExited: () => boolean;
    markExited: () => void;
  }): Promise<void> {
    const {
      sdkSession,
      correlationId,
      sessionIdUpdatedCallbacks,
      logPrefix,
      workingDir,
      model,
      effort,
      executablePath,
      initialPrompt,
      deferInitialTurn,
      finishExit,
      entry,
      outputCallbacks,
      agentEndCallbacks,
      assistantTextCallbacks,
      turnResultCallbacks,
      emitLogLine,
      activityEmitter,
      isExited,
      markExited,
    } = args;

    let exitCode: number | null = 0;
    let exitSignal: string | null = null;
    let nextPrompt: string | null = deferInitialTurn ? null : initialPrompt;
    let isFirstQuery = true;
    let activeAdapter: ClaudeSdkStreamAdapter | undefined;

    try {
      const { query } = await loadSdk();

      while (!sdkSession.aborted) {
        try {
          let onDeliveryObserved: DeliveryObservedCallback | undefined;
          if (nextPrompt === null) {
            const deferredTurn = await waitForResumeOrAbort(sdkSession);
            if (deferredTurn === null || sdkSession.aborted) {
              if (sdkSession.aborted) {
                exitCode = 1;
                exitSignal = 'SIGTERM';
              }
              break;
            }
            onDeliveryObserved = deferredTurn.onDeliveryObserved;
            nextPrompt = deferredTurn.prompt;
          }

          const turnPrompt = nextPrompt;
          const suppliesSystemPrompt =
            isFirstQuery &&
            !sdkSession.resumeOnFirstQuery &&
            sdkSession.storedSystemPrompt !== undefined;
          /** The exact option value this query hands the SDK, or undefined when it supplies none. */
          const suppliedSystemPrompt = suppliesSystemPrompt
            ? sdkSession.storedSystemPrompt
            : undefined;
          const dispatchedAt = Date.now();

          activityEmitter.beginTurn();
          const adapter = new ClaudeSdkStreamAdapter(logPrefix, emitLogLine, activityEmitter);
          activeAdapter = adapter;
          wireNativeStreamAdapter({
            adapter,
            assistantTextCallbacks,
            outputCallbacks,
            agentEndCallbacks,
            turnResultCallbacks,
            entry,
          });

          const useResume =
            Boolean(sdkSession.sessionId) &&
            (!isFirstQuery || sdkSession.resumeOnFirstQuery === true);

          if (sdkSession.breakoutTarget) {
            // The container may have been stopped while the session was idle (machine restart, retire).
            await sdkSession.breakoutTarget.ensureRunning();
          }
          const spawnClaudeCodeProcess = sdkSession.breakoutTarget
            ? createDockerExecClaudeSpawner(this.getBreakoutDocker(), sdkSession.breakoutTarget)
            : undefined;

          const queryInstance = query({
            prompt: nextPrompt,
            options: {
              cwd: workingDir,
              ...(model ? { model } : {}),
              maxTurns: DEFAULT_MAX_TURNS,
              pathToClaudeCodeExecutable: executablePath,
              includePartialMessages: true,
              ...(suppliedSystemPrompt !== undefined ? { systemPrompt: suppliedSystemPrompt } : {}),
              ...(useResume && sdkSession.sessionId !== undefined
                ? { resume: sdkSession.sessionId }
                : {}),
              settingSources: [],
              permissionMode: 'bypassPermissions',
              allowDangerouslySkipPermissions: true,
              effort: effort ?? DEFAULT_EFFORT,
              canUseTool: async (_toolName, input) => ({ behavior: 'allow', updatedInput: input }),
              ...(spawnClaudeCodeProcess ? { spawnClaudeCodeProcess } : {}),
            },
          });
          sdkSession.activeQuery = queryInstance;
          if (sdkSession.resumeOnFirstQuery) {
            sdkSession.resumeOnFirstQuery = false;
          }
          isFirstQuery = false;
          nextPrompt = null;

          await withTimeout(
            (async () => {
              let reportedAccepted = false;
              for await (const message of queryInstance) {
                if (sdkSession.aborted) break;
                reportQueryAccepted({
                  alreadyReported: reportedAccepted,
                  sdkSession,
                  suppliedSystemPrompt,
                  turnPrompt,
                  onDeliveryObserved,
                  dispatchedAt,
                });
                reportedAccepted = true;
                notifyResumableSessionId(
                  message,
                  sdkSession,
                  correlationId,
                  sessionIdUpdatedCallbacks
                );
                adapter.handleMessage(message);
                if (message.type === 'result') break;
              }
            })(),
            TURN_TIMEOUT_MS,
            'query'
          );

          sdkSession.activeQuery = undefined;

          if (sdkSession.aborted) {
            exitCode = 1;
            exitSignal = 'SIGTERM';
            break;
          }

          if (!adapter.turnCompletion.isComplete) {
            adapter.completeTurn({
              status: 'failed',
              source: 'claude-sdk.iterator-ended-without-result',
              error: 'Claude SDK query ended without a result message',
            });
          }
          adapter.finish();
        } catch (turnErr) {
          exitCode = 1;
          // The adapter may have already accepted a provider result; the completion
          // object makes this fallback harmless in that case.
          activeAdapter?.completeTurn(turnCompletionFromError(turnErr, 'claude-sdk.query'));
          writeSpawnError(logPrefix, turnErr, emitLogLine);
          break;
        }
      }
    } catch (err) {
      exitCode = 1;
      writeSpawnError(logPrefix, err, emitLogLine);
    } finally {
      if (isExited()) return;
      markExited();

      try {
        sdkSession.keeper.kill();
      } catch {
        // May already be dead
      }

      finishExit(exitCode, exitSignal);
    }
  }

  async spawn(options: SpawnOptions): Promise<SpawnResult> {
    const resolvedModel = requireHarnessModel(options.model, 'claude-sdk spawn');
    const { model, effort } = decodeClaudeSdkModel(resolvedModel);
    const deferInitialTurn = options.deferInitialTurn ?? false;
    const breakoutTarget = await this.resolveRoomTarget(options);
    const keeper = this.spawnKeeper(options.workingDir);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- spawnKeeper validates pid
    const pid = keeper.pid!;
    const context = options.context;
    const fullPrompt = deferInitialTurn ? '' : options.prompt;

    let executablePath: string;
    try {
      await loadSdk();
      executablePath = await resolvePathToClaudeCodeExecutable();
    } catch (err) {
      keeper.kill();
      this.deleteProcess(pid);
      throw err;
    }

    return this.startRunningSession({
      pid,
      keeper,
      context,
      workingDir: options.workingDir,
      model,
      effort,
      initialPrompt: fullPrompt,
      deferInitialTurn,
      storedSystemPrompt: options.systemPrompt,
      executablePath,
      breakoutTarget,
      onSystemPromptObserved: options.onSystemPromptObserved,
    });
  }
}
