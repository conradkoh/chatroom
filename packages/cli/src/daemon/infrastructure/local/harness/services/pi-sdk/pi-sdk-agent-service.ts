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

import type { ChildProcess } from 'node:child_process';

import type { AgentSession, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Effect } from 'effect';

import {
  formatPiSdkLoadError,
  getBundledPiSdkVersion,
  importBundledPiSdk,
} from './pi-sdk-package.js';
import { PiSdkStreamAdapter, type PiSessionEvent } from './pi-sdk-stream-adapter.js';
import { getActiveAIGatewayRouting } from '../../gateway-routing/active-routing.js';
import { GATEWAY_PROVIDER_ID } from '../../gateway-routing/constants.js';
import { getActivePiModelRuntimeOptions } from '../../gateway-routing/pi-routing.js';
import { assertGatewayModelSelection } from '../../gateway-routing/selection.js';
import {
  createHarnessActivityEmitter,
  type HarnessActivityEmitter,
} from '../../harness-activity-emitter.js';
import { buildAgentLogPrefix, formatAgentLogLine } from '../agent-log-format.js';
import { BaseCLIAgentService, type CLIAgentServiceDeps } from '../base-cli-agent-service.js';
import { DetectionResult } from '../detection-result.js';
import { getPiSessionDir } from './pi-session-dir.js';
import { expandPiModelVariantIds, parsePiSpawnModel, resolvePiThinkingLevel } from './pure.js';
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
const HOST_PI_AUTH_MISSING =
  'No Pi provider on this machine is authenticated, so a main-room pi-sdk agent cannot start. Run `pi auth login <provider>`, then restart the agent.';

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

export type PiSdkAgentServiceDeps = CLIAgentServiceDeps;

let cachedSdkPackageVersion: string | undefined;

function getSdkPackageVersion(): string {
  if (cachedSdkPackageVersion) return cachedSdkPackageVersion;
  cachedSdkPackageVersion = getBundledPiSdkVersion();
  return cachedSdkPackageVersion;
}

/** One issued turn with its optional accepted-delivery observer. Single pending entry, as before. */
interface QueuedTurn {
  readonly prompt: string;
  readonly onDeliveryObserved?: DeliveryObservedCallback | undefined;
}

interface SdkSession {
  session: AgentSession;
  model: string;
  unsubscribe?: (() => void) | undefined;
  /** Host keeper child. */
  keeper?: ChildProcess | undefined;
  aborted: boolean;
  /** System prompt prepended to the first injected turn when deferInitialTurn is set (host only). */
  storedSystemPrompt?: string | undefined;
  resumeResolve?: ((turn: QueuedTurn) => void) | undefined;
  abortResolve?: (() => void) | undefined;
  pendingResumeTurn?: QueuedTurn | undefined;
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
  return sdk.ModelRuntime.create(getActivePiModelRuntimeOptions());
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

  constructor(deps?: Partial<PiSdkAgentServiceDeps>) {
    super(deps);
  }

  /** This machine's Pi model runtime, or null when it has no authenticated provider. */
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

  /** The runtime a main-room turn authenticates from, or the refusal naming the remedy. */
  private async requireHostModelRuntime(): Promise<ModelRuntime> {
    const modelRuntime = await this.hostModelRuntime();
    if (modelRuntime) return modelRuntime;
    throw new Error(HOST_PI_AUTH_MISSING);
  }

  /** Advertised when this machine has an authenticated Pi provider. */
  async isInstalled(): Promise<boolean> {
    return this.hasHostPiModels();
  }

  /** Tri-state detection for the machine report: the same rule as `isInstalled()`. */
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
    try {
      const gatewayActive = getActiveAIGatewayRouting() !== undefined;
      const modelRuntime = await createModelRuntime();
      return (await modelRuntime.getAvailable())
        .filter((entry) => gatewayActive || entry.provider !== GATEWAY_PROVIDER_ID)
        .flatMap((entry) => expandPiModelVariantIds(`${entry.provider}/${entry.id}`, entry));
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
        await withTimeout(session.session.abort(), ABORT_TIMEOUT_MS, 'session.abort');
      } catch (err) {
        console.warn(
          `[pi-sdk] session.abort for pid=${pid} failed:`,
          err instanceof Error ? err.message : err
        );
      }
      try {
        session.session.dispose();
      } catch {
        // Best-effort cleanup
      }
      try {
        session.keeper?.kill();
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
    session: AgentSession;
    harnessSessionId: string;
    context: SpawnContext;
    model: string;
    initialPrompt: string;
    deferInitialTurn?: boolean | undefined;
    storedSystemPrompt?: string | undefined;
    keeper?: ChildProcess | undefined;
  }): SpawnResult {
    const {
      pid,
      session,
      harnessSessionId,
      context,
      model,
      initialPrompt,
      deferInitialTurn = false,
      storedSystemPrompt,
      keeper,
    } = args;

    const entry = this.registerProcess(pid, context);
    const activityEmitter = createHarnessActivityEmitter();
    const logPrefix = buildAgentLogPrefix('pi-sdk', context);

    const sdkSession: SdkSession = {
      session,
      model,
      keeper,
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

    // Latched: the turn loop and the keeper's exit can both end the process.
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
            sdkSession.unsubscribe = sdkSession.session.subscribe(onSessionEvent);

            const dispatchedAt = Date.now();
            await withTimeout(
              sdkSession.session.prompt(nextPrompt),
              PROMPT_TIMEOUT_MS,
              'session.prompt'
            );
            // Accepted: the session settled this turn. Report the *original* dispatch time.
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
          sdkSession.session.dispose();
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
    const model = requireHarnessModel(options.model, 'pi-sdk spawn');
    assertGatewayModelSelection(model, 'pi-sdk');
    return this.spawnOnHost({ options, model, deferInitialTurn });
  }

  /** The host spawn: a keeper process plus an in-process AgentSession on this machine. */
  private async spawnOnHost(args: {
    options: SpawnOptions;
    model: string;
    deferInitialTurn: boolean;
  }): Promise<SpawnResult> {
    const { options, model, deferInitialTurn } = args;
    // Refused here, before the keeper starts, instead of as a bare "Pi model not found".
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
      session,
      harnessSessionId: session.sessionId,
      context: options.context,
      model,
      initialPrompt: fullPrompt,
      deferInitialTurn,
      storedSystemPrompt: options.systemPrompt,
    });
  }
}
