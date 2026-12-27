// fallow-ignore-file code-duplication complexity
/**
 * DeepseekSdkHarness — BoundHarness for the DeepSeek Harness (`dsh --profile sdk`).
 *
 * One child process serves one open session because the runtime fixes provider,
 * model, and reasoning effort at `initialize` and exposes no session-close method.
 * A gateway route gets a daemon-managed `--patch` layer and gateway env vars only
 * while active routing exists with non-empty DeepSeek definitions and a patch path.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

import { DeepseekSdkSession } from './deepseek-session.js';
import type { DeepseekSessionCallbacks } from './deepseek-session.js';
import { buildAgentSpawnEnv } from '../../../../../../infrastructure/convex/spawn-env.js';
import { getMachineId } from '../../../../../../infrastructure/machine/storage.js';
import type {
  BoundHarness,
  BoundHarnessFactory,
  ModelInfo,
  NewSessionConfig,
  ResumeHarnessSessionOptions,
  StartBoundHarnessConfig,
} from '../../../../../domain/entities/bound-harness.js';
import type { OpenCodeSessionId } from '../../../../../domain/entities/harness-session.js';
import type {
  PublishedAgent,
  PublishedProvider,
} from '../../../../../domain/entities/machine-capabilities.js';
import {
  getActiveAIGatewayDeepseekModels,
  getActiveAIGatewayDeepseekPatchPath,
  getActiveAIGatewayRouting,
} from '../../gateway-routing/active-routing.js';
import { GATEWAY_PROVIDER_ID } from '../../gateway-routing/constants.js';
import { assertGatewayModelSelection } from '../../gateway-routing/selection.js';
import {
  listDeepseekModelInfos,
  listDeepseekProviders,
  resolveDeepseekRoute,
} from '../../services/deepseek-sdk/deepseek-model-catalog.js';
import type { DeepseekRoute } from '../../services/deepseek-sdk/deepseek-model-catalog.js';
import {
  DeepseekRpcClient,
  type DeepseekChildLike,
  type DeepseekRpcClientOptions,
  type InitializeParams,
} from '../../services/deepseek-sdk/deepseek-rpc-client.js';
import {
  DEEPSEEK_DISPLAY_NAME,
  DEEPSEEK_HARNESS_ID,
  buildDeepseekChildEnv,
  deepseekHomePath,
  deepseekLaunchArgs,
  ensureDeepseekHome,
  requireDeepseekLaunch,
} from '../../services/deepseek-sdk/deepseek-sdk-package.js';
import type {
  DeepseekLaunchInfo,
  DeepseekPermissionMode,
} from '../../services/deepseek-sdk/deepseek-sdk-package.js';

const RUNTIME_SERVER_NAME = 'deepseek-harness-sdk-runtime';

export interface DeepseekSdkHarnessOptions {
  readonly cwd: string;
  readonly launch: DeepseekLaunchInfo;
  readonly dshHome: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly spawnProcess?: typeof nodeSpawn | undefined;
  readonly clientOptions?: Omit<DeepseekRpcClientOptions, 'redact'> | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly promptTimeoutMs?: number | undefined;
  readonly extraPatchPaths?: readonly string[] | undefined;
  readonly permissionMode?: DeepseekPermissionMode | undefined;
  readonly onClient?: ((client: DeepseekRpcClient) => void) | undefined;
  readonly sessionCallbacks?: DeepseekSessionCallbacks | undefined;
}

// fallow-ignore-next-line unused-export
export class DeepseekSdkHarness implements BoundHarness {
  readonly type = DEEPSEEK_HARNESS_ID;
  readonly displayName = DEEPSEEK_DISPLAY_NAME;
  readonly cwd: string;

  private readonly options: DeepseekSdkHarnessOptions;
  private closed = false;
  private readonly sessions = new Map<string, DeepseekSdkSession>();

  constructor(options: DeepseekSdkHarnessOptions) {
    this.options = options;
    this.cwd = options.cwd;
  }

  async models(): Promise<readonly ModelInfo[]> {
    return listDeepseekModelInfos();
  }

  async listAgents(): Promise<readonly PublishedAgent[]> {
    return [{ name: 'builder', mode: 'primary' }];
  }

  async listProviders(): Promise<readonly PublishedProvider[]> {
    return listDeepseekProviders();
  }

  async newSession(config: NewSessionConfig): Promise<DeepseekSdkSession> {
    if (this.closed) throw new Error('Harness is closed');
    assertGatewayModelSelection(config.model, 'deepseek-sdk');
    const route = resolveDeepseekRoute(config.model);
    // A persisted harness session id also names the runtime session, so resume reuses it.
    const opencodeSessionId = (config.harnessSessionId ?? randomUUID()) as OpenCodeSessionId;
    const client = await this.spawnRouteProcess(route);
    const session = new DeepseekSdkSession({
      opencodeSessionId,
      sessionTitle: config.title ?? '',
      route,
      client,
      onClose: (id) => {
        this.sessions.delete(id);
      },
      promptTimeoutMs: this.options.promptTimeoutMs,
      callbacks: this.options.sessionCallbacks,
    });
    this.sessions.set(opencodeSessionId, session);
    return session;
  }

  async resumeSession(
    sessionId: OpenCodeSessionId,
    options?: ResumeHarnessSessionOptions
  ): Promise<DeepseekSdkSession> {
    if (this.closed) throw new Error('Harness is closed');
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;

    const model = options?.model;
    if (!model) {
      throw new Error('DeepSeek resume requires a model (deepseek-sdk resumeSession)');
    }
    assertGatewayModelSelection(model, 'deepseek-sdk');
    const route = resolveDeepseekRoute(model);
    const client = await this.spawnRouteProcess(route);
    try {
      await client.sessionResume({
        sessionId,
        ...(this.options.permissionMode !== undefined
          ? { permissionMode: this.options.permissionMode }
          : {}),
      });
    } catch (error) {
      await client.close().catch(() => undefined);
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`DeepSeek session ${sessionId} could not be resumed: ${message}`);
    }
    const session = new DeepseekSdkSession({
      opencodeSessionId: sessionId,
      sessionTitle: '',
      route,
      client,
      onClose: (id) => {
        this.sessions.delete(id);
      },
      promptTimeoutMs: this.options.promptTimeoutMs,
      callbacks: this.options.sessionCallbacks,
    });
    this.sessions.set(sessionId, session);
    return session;
  }

  async fetchSessionTitle(_opencodeSessionId: string): Promise<string | undefined> {
    return undefined;
  }

  isAlive(): boolean {
    return !this.closed;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const sessions = [...this.sessions.values()];
    await Promise.all(sessions.map((session) => session.close().catch(() => undefined)));
    this.sessions.clear();
  }

  private async spawnRouteProcess(route: DeepseekRoute): Promise<DeepseekRpcClient> {
    const routing = getActiveAIGatewayRouting();
    const models = getActiveAIGatewayDeepseekModels();
    const patchPath = getActiveAIGatewayDeepseekPatchPath();
    const gatewayActive =
      route.provider === GATEWAY_PROVIDER_ID &&
      routing !== undefined &&
      models.length > 0 &&
      patchPath !== undefined;
    if (route.provider === GATEWAY_PROVIDER_ID && !gatewayActive) {
      throw new Error(
        `AI Gateway model catalog is unavailable, so model ${route.provider}/${route.model} cannot run. Retry when the DeepSeek gateway model definitions are available.`
      );
    }

    const env = buildDeepseekChildEnv({
      baseEnv: this.options.baseEnv,
      dshHome: this.options.dshHome,
      gatewayRouting: gatewayActive ? routing : undefined,
      gatewayPatchPath: gatewayActive ? patchPath : undefined,
      gatewayModelsActive: gatewayActive,
      permissionMode: this.options.permissionMode,
    });
    const args = [
      ...this.options.launch.argsPrefix,
      ...deepseekLaunchArgs(
        gatewayActive ? patchPath : undefined,
        ...(this.options.extraPatchPaths ?? [])
      ),
    ];
    const spawnProcess = this.options.spawnProcess ?? nodeSpawn;
    const child = spawnProcess(this.options.launch.command, args, {
      cwd: this.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    if (!child.stdin || !child.stdout || !child.stderr) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Best-effort cleanup.
      }
      throw new Error('DeepSeek Harness process did not expose stdio pipes');
    }

    const configuredStderr = this.options.clientOptions?.onStderr;
    const onStderr =
      configuredStderr ??
      (this.options.log
        ? (line: string) => this.options.log?.(`[deepseek-sdk] ${line}`)
        : undefined);
    // The stdio pipe check above proves stdin/stdout/stderr are non-null; the port narrows them.
    const client = new DeepseekRpcClient(child as unknown as DeepseekChildLike, {
      ...this.options.clientOptions,
      ...(onStderr ? { onStderr } : {}),
      redact: [...(gatewayActive && routing ? [routing.token] : [])],
    });

    try {
      this.options.onClient?.(client);
      client.start();
      const params: InitializeParams = {
        cwd: this.cwd,
        approvalRequests: true,
        provider: route.provider,
        model: route.model,
        ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
      };
      const result = await client.initialize(params);
      if (result?.serverInfo?.name !== RUNTIME_SERVER_NAME) {
        throw new Error(
          `DeepSeek harness runtime returned an unexpected server identity: ${String(result?.serverInfo?.name)}`
        );
      }
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }
}

export interface DeepseekSdkHarnessFactoryDeps {
  readonly requireLaunch?: typeof requireDeepseekLaunch | undefined;
  readonly getMachineId?: (() => Promise<string | null>) | undefined;
  readonly machineId?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly spawnEnv?: ((resolvedConvexUrl: string) => NodeJS.ProcessEnv) | undefined;
  readonly baseEnv?: NodeJS.ProcessEnv | undefined;
  readonly spawnProcess?: typeof nodeSpawn | undefined;
  readonly clientOptions?: Omit<DeepseekRpcClientOptions, 'redact'> | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly promptTimeoutMs?: number | undefined;
}

// fallow-ignore-next-line unused-export
export async function startDeepseekSdkHarnessWithDeps(
  config: StartBoundHarnessConfig,
  deps: DeepseekSdkHarnessFactoryDeps = {}
): Promise<DeepseekSdkHarness> {
  const launch = await (deps.requireLaunch ?? requireDeepseekLaunch)();
  const machineId = deps.machineId ?? (await (deps.getMachineId ?? getMachineId)());
  if (!machineId) {
    throw new Error(
      'deepseek-sdk unavailable: the machine id is not registered, so DSH_HOME cannot be resolved.'
    );
  }
  const dshHome = deepseekHomePath(machineId, deps.homeDir ?? homedir());
  await ensureDeepseekHome(dshHome);
  const baseEnv = deps.baseEnv ?? (deps.spawnEnv ?? buildAgentSpawnEnv)(config.resolvedConvexUrl);
  return new DeepseekSdkHarness({
    cwd: config.workingDir,
    launch,
    dshHome,
    baseEnv,
    spawnProcess: deps.spawnProcess,
    clientOptions: deps.clientOptions,
    log: deps.log,
    promptTimeoutMs: deps.promptTimeoutMs,
  });
}

export const startDeepseekSdkHarness: BoundHarnessFactory = (config) =>
  startDeepseekSdkHarnessWithDeps(config, {});
