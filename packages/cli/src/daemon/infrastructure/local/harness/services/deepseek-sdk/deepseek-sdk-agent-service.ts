// fallow-ignore-file unused-class-member complexity
/**
 * DeepseekSdkAgentService — RemoteAgentService for the DeepSeek Harness.
 *
 * Detection reads a PATH `dsh` launcher pinned to `0.4.0-rc.2`. Main-room
 * `spawn()` starts one `dsh --profile sdk` child per session with the role
 * persona patch, the `workspace-write` preset, and an `allowed-once` approval
 * responder. `resumeTurn()` sends task text through `session/prompt`, and
 * `stop()` ends the child through protocol `shutdown`.
 */

import type { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

import { Effect } from 'effect';

import {
  removeDeepseekMainRoomPatch,
  writeDeepseekMainRoomPatch,
  type DeepseekMainRoomPatch,
} from './deepseek-main-room-patch.js';
import {
  deepseekMainRoomSessionKey,
  readDeepseekMainRoomSession,
  writeDeepseekMainRoomSession,
  type DeepseekMainRoomSessionRecord,
} from './deepseek-main-room-session-store.js';
import {
  deepseekRoutesEqual,
  listDeepseekModelIds,
  resolveDeepseekRoute,
  type DeepseekRoute,
} from './deepseek-model-catalog.js';
import {
  DeepseekRpcError,
  type ApprovalRequestResult,
  type DeepseekRpcClientOptions,
} from './deepseek-rpc-client.js';
import {
  DEEPSEEK_COMMAND,
  DEEPSEEK_DISPLAY_NAME,
  DEEPSEEK_HARNESS_ID,
  DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
  DEEPSEEK_PINNED_VERSION,
  deepseekHomePath,
  detectDeepseekInstallation,
  ensureDeepseekHome,
  requireDeepseekLaunch,
} from './deepseek-sdk-package.js';
import { buildAgentSpawnEnv } from '../../../../../../infrastructure/convex/spawn-env.js';
import type { DirectHarnessSessionEvent } from '../../../../../domain/entities/direct-harness-session.js';
import type {
  HarnessSessionId,
  OpenCodeSessionId,
} from '../../../../../domain/entities/harness-session.js';
import { DeepseekSdkHarness } from '../../adapters/deepseek-sdk/deepseek-harness.js';
import type {
  DeepseekSdkSession,
  DeepseekSessionCallbacks,
} from '../../adapters/deepseek-sdk/deepseek-session.js';
import { assertGatewayModelSelection } from '../../gateway-routing/selection.js';
import {
  createHarnessActivityEmitter,
  type HarnessActivityEmitter,
} from '../../harness-activity-emitter.js';
import { buildAgentLogPrefix, formatAgentLogLine } from '../agent-log-format.js';
import { BaseCLIAgentService, type CLIAgentServiceDeps } from '../base-cli-agent-service.js';
import type { DetectionResult } from '../detection-result.js';
import {
  reportObservation,
  type DeliveryObservedCallback,
  type SpawnContext,
  type SpawnOptions,
  type SpawnResult,
  type SystemPromptObservation,
  type VersionInfo,
} from '../remote-agent-service.js';
import { requireHarnessModel } from '../require-harness-model.js';
import {
  createTurnCompletion,
  type TurnCompletion,
  type TurnCompletionResult,
} from '../turn-completion.js';

let wrongVersionWarned = false;

const KILL_TIMEOUT_MS = 5_000;
const KILL_POLL_INTERVAL_MS = 200;

export interface DeepseekSdkAgentServiceDeps extends CLIAgentServiceDeps {
  requireLaunch?: typeof requireDeepseekLaunch | undefined;
  getMachineId?: (() => Promise<string | null>) | undefined;
  machineId?: string | undefined;
  homeDir?: string | undefined;
  spawnProcess?: typeof nodeSpawn | undefined;
  spawnEnv?: typeof buildAgentSpawnEnv | undefined;
  baseEnv?: NodeJS.ProcessEnv | undefined;
  clientOptions?: Omit<DeepseekRpcClientOptions, 'redact'> | undefined;
  log?: ((line: string) => void) | undefined;
  now?: (() => number) | undefined;
}

interface MainRoomTurn {
  readonly completion: TurnCompletion;
}

interface MainRoomLiveSession {
  readonly pid: number;
  readonly harness: DeepseekSdkHarness;
  readonly session: DeepseekSdkSession;
  readonly sessionId: string;
  readonly route: DeepseekRoute;
  readonly context: SpawnContext;
  readonly rolePrompt: string;
  readonly patch: DeepseekMainRoomPatch;
  readonly activityEmitter: HarnessActivityEmitter;
  readonly exitCallbacks: ((info: {
    code: number | null;
    signal: string | null;
    context: SpawnContext;
  }) => void)[];
  readonly outputCallbacks: (() => void)[];
  readonly agentEndCallbacks: (() => void)[];
  readonly turnResultCallbacks: ((result: TurnCompletionResult) => void)[];
  readonly assistantTextCallbacks: ((text: string) => void)[];
  readonly logLineCallbacks: ((line: string) => void)[];
  readonly systemObserver?: ((observation: SystemPromptObservation) => void) | undefined;
  readonly systemPromptAppliedAt: number;
  systemObserved: boolean;
  activeTurn?: MainRoomTurn | undefined;
  closing: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The applied persona text from a live `system/message` event, when the section is active. */
function extractPersonaPrefixText(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  const source = isRecord(message.source) ? message.source : undefined;
  if (!source || source.kind !== 'system-prompt') return undefined;
  const sections = Array.isArray(source.sections) ? source.sections : [];
  const content = Array.isArray(message.content) ? message.content : [];
  for (const section of sections) {
    if (!isRecord(section) || section.name !== 'deployment:persona-prefix') continue;
    if (section.state !== 'active' || typeof section.contentIndex !== 'number') continue;
    const block = content[section.contentIndex];
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      return block.text;
    }
  }
  return undefined;
}

function recordMatchesRoute(record: DeepseekMainRoomSessionRecord, route: DeepseekRoute): boolean {
  return deepseekRoutesEqual(
    {
      provider: record.provider,
      model: record.model,
      ...(record.reasoningEffort === undefined ? {} : { reasoningEffort: record.reasoningEffort }),
    },
    route
  );
}

export class DeepseekSdkAgentService extends BaseCLIAgentService {
  readonly id = DEEPSEEK_HARNESS_ID;
  readonly displayName = DEEPSEEK_DISPLAY_NAME;
  readonly command = DEEPSEEK_COMMAND;

  private readonly serviceDeps: Partial<DeepseekSdkAgentServiceDeps>;
  private readonly liveByPid = new Map<number, MainRoomLiveSession>();
  private readonly pidBySessionId = new Map<string, number>();

  constructor(deps?: Partial<DeepseekSdkAgentServiceDeps>) {
    super(deps);
    this.serviceDeps = deps ?? {};
  }

  async isInstalled(): Promise<boolean> {
    const detection = await detectDeepseekInstallation();
    if (
      detection.result._tag === 'DetectionError' &&
      detection.version !== undefined &&
      !wrongVersionWarned
    ) {
      wrongVersionWarned = true;
      console.warn(`[deepseek-sdk] ${detection.result.reason}`);
    }
    return detection.result._tag === 'Installed';
  }

  override detectInstallationEffect(): Effect.Effect<DetectionResult, never> {
    return Effect.promise(async () => (await detectDeepseekInstallation()).result);
  }

  async getVersion(): Promise<VersionInfo | null> {
    const detection = await detectDeepseekInstallation();
    if (detection.result._tag !== 'Installed') return null;
    return { version: DEEPSEEK_PINNED_VERSION, major: 0 };
  }

  async listModels(): Promise<string[]> {
    try {
      return listDeepseekModelIds();
    } catch (err) {
      console.warn('[deepseek-sdk] listModels failed:', err instanceof Error ? err.message : err);
      return [];
    }
  }

  async spawn(options: SpawnOptions): Promise<SpawnResult> {
    const model = requireHarnessModel(options.model, `${DEEPSEEK_HARNESS_ID} spawn`);
    assertGatewayModelSelection(model, DEEPSEEK_HARNESS_ID);
    const route = resolveDeepseekRoute(model);

    const launch = await (this.serviceDeps.requireLaunch ?? requireDeepseekLaunch)();
    const contextMachineId = options.context.machineId.trim();
    const machineId =
      this.serviceDeps.machineId ??
      (contextMachineId.length > 0 ? contextMachineId : undefined) ??
      (this.serviceDeps.getMachineId ? await this.serviceDeps.getMachineId() : null);
    if (!machineId) {
      throw new Error(
        'deepseek-sdk unavailable: the machine id is not registered, so DSH_HOME cannot be resolved.'
      );
    }
    const dshHome = deepseekHomePath(machineId, this.serviceDeps.homeDir ?? homedir());
    await ensureDeepseekHome(dshHome);
    const baseEnv =
      this.serviceDeps.baseEnv ??
      (this.serviceDeps.spawnEnv ?? buildAgentSpawnEnv)(options.resolvedConvexUrl);

    const sessionKey = deepseekMainRoomSessionKey({
      chatroomId: options.context.chatroomId,
      role: options.context.role,
      workingDir: options.workingDir,
    });
    const stored = await readDeepseekMainRoomSession(dshHome, sessionKey);
    const resume =
      options.wantResume === true && stored !== undefined && recordMatchesRoute(stored, route);
    let sessionId = resume && stored !== undefined ? stored.sessionId : randomUUID();
    if (resume) {
      const existingPid = this.pidBySessionId.get(sessionId);
      if (existingPid !== undefined) await this.stop(existingPid);
    }

    const logPrefix = buildAgentLogPrefix(DEEPSEEK_HARNESS_ID, options.context);
    const logLineCallbacks: ((line: string) => void)[] = [];
    const emitLogLine = (line: string): void => {
      this.serviceDeps.log?.(line);
      for (const cb of logLineCallbacks) cb(line);
    };

    const patch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId,
      rolePrompt: options.systemPrompt,
    });
    const systemPromptAppliedAt = this.now();

    const activityEmitter = createHarnessActivityEmitter();
    const exitCallbacks: MainRoomLiveSession['exitCallbacks'] = [];
    const outputCallbacks: (() => void)[] = [];
    const agentEndCallbacks: (() => void)[] = [];
    const turnResultCallbacks: ((result: TurnCompletionResult) => void)[] = [];
    const assistantTextCallbacks: ((text: string) => void)[] = [];
    let live: MainRoomLiveSession | undefined;

    const sessionCallbacks: DeepseekSessionCallbacks = {
      onAssistantMessage: () => {
        if (live === undefined) return;
        for (const cb of live.outputCallbacks) cb();
        live.activityEmitter.emit({
          kind: 'progress',
          source: 'deepseek-sdk.assistant_message',
          at: this.now(),
        });
      },
      onToolActivity: (info) => {
        if (live === undefined) return;
        for (const cb of live.outputCallbacks) cb();
        live.activityEmitter.emit({
          kind: 'progress',
          source: info.kind === 'call' ? 'deepseek-sdk.tool_call' : 'deepseek-sdk.tool_result',
          at: this.now(),
        });
        if (info.kind === 'call') {
          emitLogLine(formatAgentLogLine(logPrefix, 'tool', info.toolName ?? 'unknown'));
        }
      },
      onSystemMessage: (message) => {
        if (live === undefined || live.systemObserved || live.systemObserver === undefined) return;
        const text = extractPersonaPrefixText(message);
        if (text === undefined || text !== live.rolePrompt) return;
        live.systemObserved = true;
        reportObservation(live.systemObserver, {
          observedAt: live.systemPromptAppliedAt,
          body: { kind: 'dedicated_system', text: live.rolePrompt },
        });
      },
      onTurnSettled: (settlement) => {
        const active = live?.activeTurn;
        if (active === undefined) return;
        active.completion.complete({
          status: settlement.status,
          source:
            settlement.status === 'completed'
              ? 'deepseek-sdk.turn_end'
              : `deepseek-sdk.turn_end.${settlement.reasonKind}`,
          ...(settlement.error === undefined ? {} : { error: settlement.error }),
        });
      },
    };

    const createHarness = (): DeepseekSdkHarness => {
      return new DeepseekSdkHarness({
        cwd: options.workingDir,
        launch,
        dshHome,
        baseEnv,
        spawnProcess: this.serviceDeps.spawnProcess,
        clientOptions: this.serviceDeps.clientOptions,
        log: emitLogLine,
        extraPatchPaths: [patch.patchPath],
        permissionMode: DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
        onClient: (client) => {
          client.onRequest(async (method, params) => {
            if (method === 'approval/request') {
              const toolName = typeof params.toolName === 'string' ? params.toolName : 'unknown';
              emitLogLine(formatAgentLogLine(logPrefix, 'approval', `allowed-once ${toolName}`));
              return { outcome: 'allowed-once' } satisfies ApprovalRequestResult;
            }
            throw new DeepseekRpcError(-32601, `Method not found: ${method}`);
          });
        },
        sessionCallbacks,
      });
    };

    let harness: DeepseekSdkHarness | undefined;
    try {
      harness = createHarness();
      let session: DeepseekSdkSession | undefined;
      if (resume) {
        try {
          // The stored record schema proved a non-empty string; the brand only carries that id.
          session = await harness.resumeSession(sessionId as OpenCodeSessionId, { model });
        } catch (error) {
          emitLogLine(
            formatAgentLogLine(
              logPrefix,
              'warn',
              `DeepSeek session ${sessionId} could not be resumed; starting a new session (${errorMessage(error)})`
            )
          );
          await harness.close().catch(() => undefined);
          sessionId = randomUUID();
          harness = createHarness();
        }
      }
      if (session === undefined) {
        // This UUID names both the runtime session id and the persisted resume id.
        session = await harness.newSession({
          model,
          harnessSessionId: sessionId as HarnessSessionId,
        });
      }
      const pid = session.pid;
      if (pid === undefined) {
        throw new Error('DeepSeek Harness child did not expose a pid');
      }

      const openedHarness = harness;
      const openedSession = session;
      live = {
        pid,
        harness: openedHarness,
        session: openedSession,
        sessionId,
        route,
        context: options.context,
        rolePrompt: options.systemPrompt,
        patch,
        activityEmitter,
        exitCallbacks,
        outputCallbacks,
        agentEndCallbacks,
        turnResultCallbacks,
        assistantTextCallbacks,
        logLineCallbacks,
        systemObserver: options.onSystemPromptObserved,
        systemPromptAppliedAt,
        systemObserved: false,
        activeTurn: undefined,
        closing: false,
      };
      const liveSession = live;

      this.liveByPid.set(pid, liveSession);
      this.pidBySessionId.set(liveSession.sessionId, pid);
      this.registerProcess(pid, options.context);

      const unsubscribes: (() => void)[] = [];
      let exitHandled = false;
      let exitObservation: { code: number | null; signal: string | null } | undefined;

      const handleChildExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        if (exitHandled) return;
        exitHandled = true;
        exitObservation = { code, signal };
        this.removeLive(liveSession);
        for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
        this.deleteProcess(pid);
        void removeDeepseekMainRoomPatch(liveSession.patch).catch(() => undefined);
        for (const cb of liveSession.exitCallbacks) {
          cb({ code, signal, context: liveSession.context });
        }
      };

      const handleMessagePartDelta = (event: DirectHarnessSessionEvent): void => {
        if (event.type !== 'message.part.delta' || !isRecord(event.payload)) return;
        const delta = typeof event.payload.delta === 'string' ? event.payload.delta : '';
        if (delta.length === 0) return;
        if (event.payload.partType === 'reasoning') {
          emitLogLine(formatAgentLogLine(logPrefix, 'thinking', delta));
          return;
        }
        emitLogLine(formatAgentLogLine(logPrefix, 'text', delta));
        for (const cb of liveSession.assistantTextCallbacks) cb(delta);
      };

      unsubscribes.push(liveSession.session.onEvent(handleMessagePartDelta));
      unsubscribes.push(liveSession.session.onExit(handleChildExit));

      const result: SpawnResult = {
        pid,
        harnessSessionId: liveSession.session.opencodeSessionId,
        activityEmitter,
        onExit: (cb) => {
          liveSession.exitCallbacks.push(cb);
          if (exitObservation !== undefined) {
            const observed = exitObservation;
            setImmediate(() => {
              cb({ code: observed.code, signal: observed.signal, context: liveSession.context });
            });
          }
        },
        onOutput: (cb) => {
          liveSession.outputCallbacks.push(cb);
        },
        onLogLine: (cb) => {
          liveSession.logLineCallbacks.push(cb);
        },
        onAgentEnd: (cb) => {
          liveSession.agentEndCallbacks.push(cb);
        },
        onTurnResult: (cb) => {
          liveSession.turnResultCallbacks.push(cb);
        },
        onAssistantText: (cb) => {
          liveSession.assistantTextCallbacks.push(cb);
        },
      };

      try {
        await writeDeepseekMainRoomSession(dshHome, sessionKey, {
          sessionId: liveSession.sessionId,
          provider: route.provider,
          model: route.model,
          ...(route.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: route.reasoningEffort }),
        });
      } catch (error) {
        emitLogLine(
          formatAgentLogLine(
            logPrefix,
            'warn',
            `DeepSeek main-room session record write failed: ${errorMessage(error)}`
          )
        );
      }

      if (options.deferInitialTurn !== true) {
        setImmediate(() => {
          void this.resumeTurn(pid, String(options.prompt)).catch((error: unknown) => {
            emitLogLine(formatAgentLogLine(logPrefix, 'spawn-error', errorMessage(error)));
          });
        });
      }

      return result;
    } catch (error) {
      if (live !== undefined) {
        this.removeLive(live);
        this.deleteProcess(live.pid);
      }
      if (harness !== undefined) await harness.close().catch(() => undefined);
      await removeDeepseekMainRoomPatch(patch).catch(() => undefined);
      throw error;
    }
  }

  async resumeTurn(
    pid: number,
    prompt: string,
    onDeliveryObserved?: DeliveryObservedCallback
  ): Promise<void> {
    const live = this.liveByPid.get(pid);
    if (live === undefined) throw new Error(`No deepseek-sdk session for pid=${pid}`);
    if (live.closing) throw new Error('DeepSeek session is closing');
    if (live.activeTurn !== undefined) {
      throw new Error('DeepSeek session already has an active prompt');
    }

    const completion = createTurnCompletion();
    completion.onComplete((result) => {
      if (live.activeTurn?.completion === completion) live.activeTurn = undefined;
      for (const cb of live.turnResultCallbacks) cb(result);
      for (const cb of live.agentEndCallbacks) cb();
    });
    live.activeTurn = { completion };
    live.activityEmitter.beginTurn();
    const dispatchedAt = this.now();
    try {
      await live.session.startPrompt({
        agent: live.context.role,
        parts: [{ type: 'text', text: prompt }],
      });
    } catch (error) {
      if (live.activeTurn?.completion === completion) live.activeTurn = undefined;
      throw error;
    }
    reportObservation(onDeliveryObserved, { text: prompt, observedAt: dispatchedAt });
  }

  override async stop(pid: number): Promise<void> {
    const live = this.liveByPid.get(pid);
    if (live === undefined) {
      await this.terminateSinglePid(pid);
      this.untrack(pid);
      return;
    }
    live.closing = true;
    this.removeLive(live);
    try {
      await live.harness.close();
    } catch {
      // Continue to the single-pid signal ladder below.
    }
    await removeDeepseekMainRoomPatch(live.patch).catch(() => undefined);
    this.deleteProcess(pid);
    await this.terminateSinglePid(pid);
  }

  override untrack(pid: number): void {
    const live = this.liveByPid.get(pid);
    if (live !== undefined) {
      live.closing = true;
      this.removeLive(live);
      void removeDeepseekMainRoomPatch(live.patch).catch(() => undefined);
    }
    super.untrack(pid);
  }

  private now(): number {
    return (this.serviceDeps.now ?? (() => Date.now()))();
  }

  private removeLive(live: MainRoomLiveSession): void {
    this.liveByPid.delete(live.pid);
    if (this.pidBySessionId.get(live.sessionId) === live.pid) {
      this.pidBySessionId.delete(live.sessionId);
    }
  }

  /** Target one pid only: `super.stop` would signal the process group (`-pid`). */
  private async terminateSinglePid(pid: number): Promise<void> {
    if (!this.isAlive(pid)) return;
    try {
      this.deps.kill(pid, 'SIGTERM');
    } catch {
      return;
    }
    const deadline = Date.now() + KILL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.isAlive(pid)) return;
      await new Promise((resolve) => setTimeout(resolve, KILL_POLL_INTERVAL_MS));
    }
    try {
      this.deps.kill(pid, 'SIGKILL');
    } catch {
      // The process exited between the liveness check and the signal.
    }
  }
}
