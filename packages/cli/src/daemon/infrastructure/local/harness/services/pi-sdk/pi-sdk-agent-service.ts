/**
 * PiSdkAgentService — concrete RemoteAgentService using @earendil-works/pi-coding-agent.
 *
 * @see ../HARNESS_GUIDE.md — end-to-end guide for implementing a new harness
 *
 * Spawns an in-process Pi agent via createAgentSession, streams AgentSessionEvent
 * through PiSdkStreamAdapter, and uses a lightweight keeper child process so
 * PID-based lifecycle management in the daemon continues to work.
 *
 * SDK import is deferred via loadSdk() so load failures hide the harness instead of
 * crashing the daemon.
 */

import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';

import type { AgentSession, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { BREAKOUT_SUPPORTED_HARNESSES } from '@workspace/backend/src/domain/entities/breakout-room.js';
import { Effect } from 'effect';

import {
  formatPiSdkLoadError,
  getBundledPiSdkVersion,
  importBundledPiSdk,
} from './pi-sdk-package.js';
import { PiSdkStreamAdapter, type PiSessionEvent } from './pi-sdk-stream-adapter.js';
import {
  createHarnessActivityEmitter,
  type HarnessActivityEmitter,
} from '../../../../../services/service-interfaces.js';
import { buildAgentLogPrefix, formatAgentLogLine } from '../agent-log-format.js';
import { BaseCLIAgentService, type CLIAgentServiceDeps } from '../base-cli-agent-service.js';
import { DetectionResult } from '../detection-result.js';
import { PI_BINARY, openPiRoom, spawnRoomPi } from './pi-room-rpc.js';
import { PiRpcClient } from './pi-rpc-client.js';
import { getPiSessionDir } from './pi-session-dir.js';
import { expandPiModelVariantIds, parsePiSpawnModel, resolvePiThinkingLevel } from './pure.js';
import {
  getInstalledBreakoutExecTargets,
  type BreakoutExecTarget,
  type BreakoutExecTargetResolver,
} from '../../../breakout/breakout-exec-target.js';
import { createDockerCli, type DockerCli } from '../../../breakout/docker-cli.js';
import {
  reportObservation,
  type DeliveryObservedCallback,
  type SpawnContext,
  type SpawnOptions,
  type SpawnResult,
  type VersionInfo,
} from '../remote-agent-service.js';
import { requireHarnessModel } from '../require-harness-model.js';
import { turnCompletionFromError, type TurnCompletionResult } from '../turn-completion.js';
import { wireNativeStreamAdapter } from '../wire-native-stream-adapter.js';
import { withTimeout } from '../with-timeout.js';

type LoadedPiSdk = Awaited<ReturnType<typeof importBundledPiSdk>>;

const PI_SDK_COMMAND = 'pi-sdk';
const SESSION_CREATE_TIMEOUT_MS = 60_000;
const PROMPT_TIMEOUT_MS = 3_600_000;
const ABORT_TIMEOUT_MS = 5_000;
/**
 * The room image ships every harness in `BREAKOUT_SUPPORTED_HARNESSES`, `pi` included, so a breakout
 * room never needs this machine's Pi providers. A main-room run does — see `requireHostModelRuntime`.
 */
const ROOM_IMAGE_RUNS_PI_SDK = (BREAKOUT_SUPPORTED_HARNESSES as readonly string[]).includes(
  'pi-sdk'
);
/** A main-room turn authenticates from this machine; a room authenticates with its own credential. */
const HOST_PI_AUTH_MISSING =
  "No Pi provider on this machine is authenticated, so a main-room pi-sdk agent cannot start (breakout rooms authenticate with the room's own credential). Run `pi auth login <provider>`, then restart the agent.";

let _sdkCache: LoadedPiSdk | undefined;
let _sdkLoadError: unknown;

async function loadSdk(): Promise<LoadedPiSdk> {
  if (_sdkCache) return _sdkCache;
  if (_sdkLoadError) throw _sdkLoadError;
  try {
    _sdkCache = await importBundledPiSdk();
    return _sdkCache;
  } catch (err) {
    _sdkLoadError = err;
    throw err;
  }
}

export type PiSdkAgentServiceDeps = CLIAgentServiceDeps & {
  /** Present only in the daemon composition root; tests pass a fake resolver. */
  breakoutTargets?: BreakoutExecTargetResolver | undefined;
  /** Docker port for a room's container; defaults to the real adapter. */
  breakoutDocker?: DockerCli | undefined;
};

let cachedSdkPackageVersion: string | undefined;

function getSdkPackageVersion(): string {
  if (cachedSdkPackageVersion) return cachedSdkPackageVersion;
  cachedSdkPackageVersion = getBundledPiSdkVersion();
  return cachedSdkPackageVersion;
}

/**
 * One live Pi session's turn transport: an in-process SDK session on the host, the RPC process in a
 * room. The turn loop drives both through this seam, so the two paths cannot drift apart.
 */
interface PiTurnTransport {
  /** Starts one prompt; resolves when that turn's run has settled. */
  prompt(text: string): Promise<void>;
  /** Streams this session's events until the returned unsubscribe is called. */
  subscribe(cb: (event: PiSessionEvent) => void): () => void;
  /** Aborts the in-flight run (bounded by the transport). */
  abort(): Promise<void>;
  /** Releases the session (host: dispose; room: close stdin). */
  dispose(): void;
}

/** One issued turn with its optional accepted-delivery observer. Single pending entry, as before. */
interface QueuedTurn {
  readonly prompt: string;
  readonly onDeliveryObserved?: DeliveryObservedCallback | undefined;
}

interface SdkSession {
  transport: PiTurnTransport;
  model: string;
  unsubscribe?: (() => void) | undefined;
  /** Host keeper child. A room tracks the `docker exec` child instead and has no keeper. */
  keeper?: ChildProcess | undefined;
  /** The room's `docker exec -i` child; its patched `kill()` signals the container process too. */
  containerChild?: ChildProcessWithoutNullStreams | undefined;
  aborted: boolean;
  /** System prompt prepended to the first injected turn when deferInitialTurn is set (host only). */
  storedSystemPrompt?: string | undefined;
  resumeResolve?: ((turn: QueuedTurn) => void) | undefined;
  abortResolve?: (() => void) | undefined;
  pendingResumeTurn?: QueuedTurn | undefined;
}

/** The host transport: today's in-process AgentSession, with the same timeouts as before. */
function hostTransport(session: AgentSession): PiTurnTransport {
  return {
    prompt: (text) => withTimeout(session.prompt(text), PROMPT_TIMEOUT_MS, 'session.prompt'),
    subscribe: (cb) => session.subscribe(cb),
    abort: () => withTimeout(session.abort(), ABORT_TIMEOUT_MS, 'session.abort'),
    dispose: () => session.dispose(),
  };
}

/** The room transport: Pi's RPC process in the container. `close()` ends stdin, so Pi shuts down. */
function rpcTransport(client: PiRpcClient): PiTurnTransport {
  return {
    prompt: (text) => client.promptAndSettle(text, PROMPT_TIMEOUT_MS),
    subscribe: (cb) => client.onEvent(cb),
    abort: () => client.abort(ABORT_TIMEOUT_MS),
    dispose: () => client.close(),
  };
}

/** Pi's stderr is diagnostics, never protocol: each line becomes an agent log line. */
function forwardPiStderr(
  client: PiRpcClient,
  logPrefix: string,
  emitLogLine: (line: string) => void
): void {
  client.onStderrLine((line) => emitLogLine(formatAgentLogLine(logPrefix, 'stderr', line)));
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

/**
 * Builds the model runtime that backs auth checks, model listing and session creation.
 *
 * SDK 1.x replaces AuthStorage + ModelRegistry with ModelRuntime. create() uses the SDK's
 * bundled catalog plus any cached models-store.json. Network refresh is off by default
 * (allowModelNetwork), so it does not depend on connectivity. A rejection is still possible:
 * isInstalled()/listModels() catch it, and session creation propagates it.
 */
async function createModelRuntime(): Promise<ModelRuntime> {
  const sdk = await loadSdk();
  return sdk.ModelRuntime.create();
}

/**
 * Resolves `provider/id` via getModel, or a bare `id` by searching the chat models.
 * getModels() is chat-only, matching the pre-1.x getAll() semantics.
 */
function resolveRequiredModel(modelRuntime: ModelRuntime, model: string) {
  const slash = model.indexOf('/');
  const resolved =
    slash === -1
      ? modelRuntime.getModels().find((entry) => entry.id === model)
      : modelRuntime.getModel(model.slice(0, slash), model.slice(slash + 1));
  if (!resolved) {
    throw new Error(`Pi model not found: ${model}`);
  }
  return resolved;
}

function writeSpawnError(
  logPrefix: string,
  err: unknown,
  emitLogLine?: (line: string) => void
): void {
  const line = formatAgentLogLine(logPrefix, 'spawn-error', formatPiSdkLoadError(err));
  if (emitLogLine) emitLogLine(line);
  else console.error(`[${new Date().toISOString()}] ${logPrefix} spawn-error]`, err);
}

export class PiSdkAgentService extends BaseCLIAgentService {
  readonly id = 'pi-sdk';
  readonly displayName = 'Pi (SDK)';
  readonly command = PI_SDK_COMMAND;

  private readonly sessions = new Map<number, SdkSession>();
  private readonly breakoutTargets: BreakoutExecTargetResolver | undefined;
  private breakoutDocker: DockerCli | undefined;

  constructor(deps?: Partial<PiSdkAgentServiceDeps>) {
    super(deps);
    this.breakoutTargets = deps?.breakoutTargets;
    this.breakoutDocker = deps?.breakoutDocker;
  }

  private getBreakoutDocker(): DockerCli {
    this.breakoutDocker ??= createDockerCli();
    return this.breakoutDocker;
  }

  private breakoutResolver(): BreakoutExecTargetResolver | undefined {
    return this.breakoutTargets ?? getInstalledBreakoutExecTargets();
  }

  /** No resolver: no directory can be a room, so only the breakout-root refusal runs. */
  private hostRoom(workingDir: string): null {
    this.assertNotBreakoutWorkingDir(workingDir);
    return null;
  }

  /** A room turn, or null for a host directory. A null resolution still refuses a room directory. */
  private async openRoom(
    resolver: BreakoutExecTargetResolver,
    chatroomId: string,
    workingDir: string
  ): Promise<BreakoutExecTarget | null> {
    const target = await openPiRoom({
      resolver,
      docker: this.getBreakoutDocker(),
      chatroomId,
      workingDir,
    });
    if (!target) this.assertNotBreakoutWorkingDir(workingDir);
    return target;
  }

  /**
   * This machine's Pi model runtime, or null when it has no authenticated provider. A room never
   * needs it; a main-room turn authenticates from it.
   */
  private async hostModelRuntime(): Promise<ModelRuntime | null> {
    const modelRuntime = await createModelRuntime();
    return (await modelRuntime.getAvailable()).length > 0 ? modelRuntime : null;
  }

  /** Whether this machine can run a main-room Pi turn; a catalog load failure is "not installed". */
  private async hasHostPiModels(): Promise<boolean> {
    try {
      return (await this.hostModelRuntime()) !== null;
    } catch (err) {
      console.warn(`[pi-sdk] unavailable: ${formatPiSdkLoadError(err)}`);
      return false;
    }
  }

  /**
   * The runtime a main-room turn authenticates from, or the refusal naming the remedy. A room turn
   * runs the room image's Pi with the room's credential and never reaches this, so a machine holding
   * only an OpenCode credential can still run pi-sdk rooms.
   */
  private async requireHostModelRuntime(): Promise<ModelRuntime> {
    const modelRuntime = await this.hostModelRuntime();
    if (modelRuntime) return modelRuntime;
    throw new Error(HOST_PI_AUTH_MISSING);
  }

  /** Advertised whenever a room could run it: the room image carries `pi`. */
  async isInstalled(): Promise<boolean> {
    return ROOM_IMAGE_RUNS_PI_SDK || (await this.hasHostPiModels());
  }

  /** Tri-state detection for the machine report: the same rule as `isInstalled()`. */
  public override detectInstallationEffect(): Effect.Effect<DetectionResult, never> {
    if (ROOM_IMAGE_RUNS_PI_SDK) return Effect.succeed(DetectionResult.Installed());
    return Effect.promise(async () => {
      const installed = await this.hasHostPiModels();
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
    try {
      const modelRuntime = await createModelRuntime();
      return (await modelRuntime.getAvailable()).flatMap((entry) =>
        expandPiModelVariantIds(`${entry.provider}/${entry.id}`, entry)
      );
    } catch (err) {
      console.warn(`[pi-sdk] listModels failed:`, err instanceof Error ? err.message : err);
      return [];
    }
  }

  private async openResumedSession(args: {
    workingDir: string;
    systemPrompt: string;
    harnessSessionId: string;
  }): Promise<AgentSession> {
    const { createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager } =
      await loadSdk();

    const modelRuntime = await createModelRuntime();
    const sessions = await SessionManager.list(args.workingDir, getPiSessionDir(args.workingDir));
    const match = sessions.find((s) => s.id === args.harnessSessionId);
    if (!match) {
      throw new Error(`Pi session ${args.harnessSessionId} not found`);
    }

    const resourceLoader = new DefaultResourceLoader({
      cwd: args.workingDir,
      agentDir: getAgentDir(),
      systemPromptOverride: () => args.systemPrompt,
    });
    await resourceLoader.reload();

    const { session } = await withTimeout(
      createAgentSession({
        cwd: args.workingDir,
        sessionManager: SessionManager.open(match.path, getPiSessionDir(args.workingDir)),
        modelRuntime,
        resourceLoader,
      }),
      SESSION_CREATE_TIMEOUT_MS,
      'createAgentSession'
    );

    return session;
  }

  async resumeTurn(
    pid: number,
    prompt: string,
    onDeliveryObserved?: DeliveryObservedCallback
  ): Promise<void> {
    const session = this.sessions.get(pid);
    if (!session) {
      throw new Error(`No pi-sdk session for pid=${pid}`);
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
      session.unsubscribe?.();
      try {
        await session.transport.abort();
      } catch (err) {
        console.warn(
          `[pi-sdk] session.abort for pid=${pid} failed:`,
          err instanceof Error ? err.message : err
        );
      }
      try {
        session.transport.dispose();
      } catch {
        // Best-effort cleanup
      }
      try {
        session.keeper?.kill();
      } catch {
        // May already be dead
      }
      try {
        // The launcher's patched kill() also signals the container-side process.
        session.containerChild?.kill('SIGTERM');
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
      throw new Error('Failed to spawn pi-sdk keeper process');
    }

    return keeper;
  }

  private async createSession(args: {
    workingDir: string;
    systemPrompt: string;
    model: string;
    /** This machine's Pi providers; `spawnOnHost` already proved one is authenticated. */
    modelRuntime: ModelRuntime;
  }): Promise<AgentSession> {
    const { createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager } =
      await loadSdk();

    const { modelRuntime } = args;
    const model = requireHarnessModel(args.model, 'pi-sdk spawn');
    const parsed = parsePiSpawnModel(model);
    const resolvedModel = resolveRequiredModel(modelRuntime, parsed.model ?? model);
    const thinkingLevel = resolvePiThinkingLevel(parsed?.thinking);

    const agentDir = getAgentDir();
    const resourceLoader = new DefaultResourceLoader({
      cwd: args.workingDir,
      agentDir,
      systemPromptOverride: () => args.systemPrompt,
    });
    await resourceLoader.reload();

    const { session } = await withTimeout(
      createAgentSession({
        cwd: args.workingDir,
        model: resolvedModel,
        ...(thinkingLevel ? { thinkingLevel } : {}),
        sessionManager: SessionManager.create(getPiSessionDir(args.workingDir)),
        modelRuntime,
        resourceLoader,
      }),
      SESSION_CREATE_TIMEOUT_MS,
      'createAgentSession'
    );

    return session;
  }

  private startRunningSession(args: {
    pid: number;
    transport: PiTurnTransport;
    harnessSessionId: string;
    context: SpawnContext;
    model: string;
    initialPrompt: string;
    deferInitialTurn?: boolean | undefined;
    storedSystemPrompt?: string | undefined;
    keeper?: ChildProcess | undefined;
    /** The room's `docker exec` child; its exit is the room process's exit. */
    containerChild?: ChildProcessWithoutNullStreams | undefined;
    /** The room's RPC client, kept only long enough to forward Pi's stderr as agent log lines. */
    rpc?: PiRpcClient | undefined;
  }): SpawnResult {
    const {
      pid,
      transport,
      harnessSessionId,
      context,
      model,
      initialPrompt,
      deferInitialTurn = false,
      storedSystemPrompt,
      keeper,
      containerChild,
      rpc,
    } = args;

    const entry = this.registerProcess(pid, context);
    const activityEmitter = createHarnessActivityEmitter();
    const logPrefix = buildAgentLogPrefix('pi-sdk', context);

    const sdkSession: SdkSession = {
      transport,
      model,
      keeper,
      containerChild,
      aborted: false,
      storedSystemPrompt,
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
    const emitLogLine = (line: string) => {
      for (const cb of logLineCallbacks) cb(line);
    };

    // Latched: the turn loop and a room's container exit can both end the process.
    let finished = false;
    const finishExit = (code: number | null, signal: string | null) => {
      if (finished) return;
      finished = true;
      sdkSession.unsubscribe?.();
      this.sessions.delete(pid);
      this.deleteProcess(pid);
      for (const cb of exitCallbacks) {
        cb({ code, signal, context });
      }
    };

    // A room's Pi process is the container child. Pi can die between turns, where the turn loop's
    // own exit path never runs, so the exit is finished here and any loop waiting for a resume
    // is released.
    containerChild?.on('exit', (code, signal) => {
      sdkSession.aborted = true;
      sdkSession.abortResolve?.();
      finishExit(code, signal);
    });
    if (rpc) forwardPiStderr(rpc, logPrefix, emitLogLine);

    this.runTurnLoop({
      session: sdkSession,
      entry,
      logPrefix,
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
      activityEmitter,
    };
  }

  private runTurnLoop(args: {
    session: SdkSession;
    entry: { lastOutputAt: number };
    logPrefix: string;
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
      session: sdkSession,
      logPrefix,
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

    void (async () => {
      let exitCode: number | null = 0;
      let exitSignal: string | null = null;
      let nextPrompt: string | null = deferInitialTurn ? null : initialPrompt;
      let prependSystemOnNextResume = deferInitialTurn;
      let activeAdapter: PiSdkStreamAdapter | undefined;
      const storedSystemPrompt = sdkSession.storedSystemPrompt;

      try {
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
              nextPrompt =
                prependSystemOnNextResume && storedSystemPrompt
                  ? `${storedSystemPrompt}\n\n${deferredTurn.prompt}`
                  : deferredTurn.prompt;
              prependSystemOnNextResume = false;
            }

            activityEmitter.beginTurn();
            const adapter = new PiSdkStreamAdapter(logPrefix, emitLogLine, activityEmitter);
            activeAdapter = adapter;
            wireNativeStreamAdapter({
              adapter,
              assistantTextCallbacks,
              outputCallbacks,
              agentEndCallbacks,
              turnResultCallbacks,
              entry,
            });

            const onSessionEvent = (event: PiSessionEvent) => {
              if (sdkSession.aborted) return;
              adapter.handleEvent(event);
            };

            sdkSession.unsubscribe?.();
            sdkSession.unsubscribe = sdkSession.transport.subscribe(onSessionEvent);

            const dispatchedAt = Date.now();
            await sdkSession.transport.prompt(nextPrompt);
            // Accepted: the transport settled this turn (host: session.prompt resolved; room: the
            // RPC answered and agent_settled arrived). Report the *original* dispatch time.
            reportObservation(onDeliveryObserved, {
              text: nextPrompt,
              observedAt: dispatchedAt,
            });

            if (sdkSession.aborted) {
              exitCode = 1;
              exitSignal = 'SIGTERM';
              break;
            }

            adapter.settleResolvedPrompt();
            adapter.finish();
            nextPrompt = null;
          } catch (turnErr) {
            exitCode = 1;
            activeAdapter?.completeTurn(turnCompletionFromError(turnErr, 'pi-sdk.prompt'));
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

        sdkSession.unsubscribe?.();
        try {
          sdkSession.transport.dispose();
        } catch {
          // Best-effort cleanup
        }
        try {
          sdkSession.keeper?.kill();
        } catch {
          // May already be dead
        }

        finishExit(exitCode, exitSignal);
      }
    })().catch((err) => {
      writeSpawnError(logPrefix, err, emitLogLine);
      if (exited) return;
      exited = true;
      try {
        sdkSession.keeper?.kill();
      } catch {
        // May already be dead
      }
      finishExit(1, null);
    });
  }

  async spawn(options: SpawnOptions): Promise<SpawnResult> {
    const deferInitialTurn = options.deferInitialTurn ?? false;
    const resolver = this.breakoutResolver();
    // Resolution (and its breakout-root refusal) comes first, exactly as the host path refused today.
    const target = resolver
      ? await this.openRoom(resolver, options.context.chatroomId, options.workingDir)
      : this.hostRoom(options.workingDir);
    const model = requireHarnessModel(options.model, 'pi-sdk spawn');
    return target
      ? this.spawnInRoom({ options, target, model, deferInitialTurn })
      : this.spawnOnHost({ options, model, deferInitialTurn });
  }

  /** The host spawn: a keeper process plus an in-process AgentSession on this machine. */
  private async spawnOnHost(args: {
    options: SpawnOptions;
    model: string;
    deferInitialTurn: boolean;
  }): Promise<SpawnResult> {
    const { options, model, deferInitialTurn } = args;
    // A main-room turn authenticates from this machine's Pi providers; a room's Pi uses the room's
    // credential. Refused here, before the keeper starts, instead of as a bare "Pi model not found".
    const modelRuntime = await this.requireHostModelRuntime();
    const keeper = this.spawnKeeper(options.workingDir);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- spawnKeeper validates pid
    const pid = keeper.pid!;
    const fullPrompt = deferInitialTurn ? '' : `${options.systemPrompt}\n\n${options.prompt}`;

    const systemObservedAt = Date.now();
    let session: AgentSession;
    try {
      session = await this.createSession({
        workingDir: options.workingDir,
        systemPrompt: options.systemPrompt,
        model,
        modelRuntime,
      });
    } catch (err) {
      keeper.kill();
      this.deleteProcess(pid);
      throw err;
    }

    // The resource-loader override is the exact text this session applies as its system prompt.
    reportObservation(options.onSystemPromptObserved, {
      observedAt: systemObservedAt,
      body: { kind: 'dedicated_system', text: options.systemPrompt },
    });

    return this.startRunningSession({
      pid,
      keeper,
      transport: hostTransport(session),
      harnessSessionId: session.sessionId,
      context: options.context,
      model,
      initialPrompt: fullPrompt,
      deferInitialTurn,
      storedSystemPrompt: options.systemPrompt,
    });
  }

  /**
   * A room spawn: Pi runs in the room container, so the tracked pid is the `docker exec` child and
   * there is no host keeper. The role system prompt travels on `--system-prompt`, and the first user
   * turn is composed as the host path composes it. The local model catalog is never consulted: the
   * container's Pi resolves the model, and this machine may hold no Pi auth.
   */
  private async spawnInRoom(args: {
    options: SpawnOptions;
    target: BreakoutExecTarget;
    model: string;
    deferInitialTurn: boolean;
  }): Promise<SpawnResult> {
    const { options, target, model, deferInitialTurn } = args;
    const parsed = parsePiSpawnModel(model);
    const thinking = resolvePiThinkingLevel(parsed.thinking);

    const systemObservedAt = Date.now();
    const child = spawnRoomPi({
      docker: this.getBreakoutDocker(),
      target,
      workingDir: options.workingDir,
      resolvedConvexUrl: options.resolvedConvexUrl,
      model: parsed.model,
      ...(thinking ? { thinking } : {}),
      systemPrompt: options.systemPrompt,
    });
    const pid = child.pid;
    if (pid == null) {
      throw new Error(`Failed to spawn ${PI_BINARY} in the room container`);
    }

    // A room's session creation is its first `get_state`, and the client owns that deadline: one
    // budget, one error naming the command plus Pi's stderr tail. Measured cold start on this
    // machine: 0.29 s for the first start in a fresh container, 0.22 s warm, so the client's 30 s
    // window is ~100× headroom.
    const client = new PiRpcClient(child);
    let harnessSessionId: string;
    try {
      const state = await client.getState();
      if (state.sessionId.length === 0) {
        throw new Error('pi rpc get_state returned no session id');
      }
      harnessSessionId = state.sessionId;
    } catch (err) {
      client.close();
      child.kill('SIGTERM');
      throw err;
    }

    // `--system-prompt` is the room's system text; `get_state` proves the session is live.
    reportObservation(options.onSystemPromptObserved, {
      observedAt: systemObservedAt,
      body: { kind: 'dedicated_system', text: options.systemPrompt },
    });

    return this.startRunningSession({
      pid,
      containerChild: child,
      rpc: client,
      transport: rpcTransport(client),
      harnessSessionId,
      context: options.context,
      model,
      initialPrompt: deferInitialTurn ? '' : `${options.systemPrompt}\n\n${options.prompt}`,
      deferInitialTurn,
    });
  }
}
