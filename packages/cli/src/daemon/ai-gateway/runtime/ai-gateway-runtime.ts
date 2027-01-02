import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { classifyKeyCheck } from './key-check.js';
import { AIGatewayKeyRotationState } from './key-rotation-state.js';
import { groupOpencodeGoModels, toPrecedenceModelId } from './model-catalog.js';
import type { ModelGroup } from './model-catalog.js';
import { createAIGatewayProxyServer } from './proxy.js';
import type { ProxyServerHandle } from './proxy.js';
import { AIGatewayRoutingState, connectionStatusEquals } from './routing-state.js';
import { AIGatewayTrafficState } from './traffic-state.js';
import { DEFAULT_KEY_CHECK_TIMEOUT_MS, NodeHttpUpstream } from './upstream.js';
import { createUsageProviderRegistry } from './usage-providers.js';
import { collectGatewayUsage, DEFAULT_USAGE_TIMEOUT_MS } from './usage-report.js';
import {
  getActiveAIGatewayRouting,
  setActiveAIGatewayAvailability,
  setActiveAIGatewayRouting,
} from '../../infrastructure/local/harness/gateway-routing/active-routing.js';
import {
  buildDeepseekGatewayModelDefinitions,
  loadDeepseekGatewayModelDefinitions,
  writeDeepseekGatewayPatch,
} from '../../infrastructure/local/harness/gateway-routing/deepseek-routing.js';
import type { DeepseekGatewayModelDefinition } from '../../infrastructure/local/harness/gateway-routing/deepseek-routing.js';
import {
  buildPiGatewayModelDefinitions,
  loadPiGatewayModelDefinitions,
  writePiGatewayModels,
} from '../../infrastructure/local/harness/gateway-routing/pi-routing.js';
import type { PiGatewayModelDefinition } from '../../infrastructure/local/harness/gateway-routing/pi-routing.js';
import type { CLIAgentServiceDeps } from '../../infrastructure/local/harness/services/base-cli-agent-service.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { fetchOpencodeRawModelCatalog } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import {
  AIGatewayConfigStore,
  moveConnectionToBottomInDraft,
  removeConnectionFromDraft,
} from '../config/file-store.js';
import {
  aiGatewayConfigPath,
  aiGatewayDeepseekPatchPath,
  aiGatewayPiModelsPath,
  aiGatewayTokenPath,
} from '../config/paths.js';
import { resolveAIGatewayPort } from '../config/port.js';
import {
  assertValidApiKey,
  assertValidLabel,
  assertValidPrecedenceConnections,
} from '../config/schema.js';
import type {
  ConnectionCreateInput,
  ConnectionDeleteInput,
  ConnectionRenameInput,
  ConnectionReplaceKeyInput,
  ConnectionSetEnabledInput,
  PrecedenceApplyInput,
  PrecedenceSetInput,
  StoredConfig,
  StoredConnection,
} from '../config/schema.js';
import { rotateAIGatewayToken } from '../config/token.js';
import { AIGatewayError } from '../errors.js';
import type {
  AIGatewayPushEvent,
  ConnectionView,
  DeleteConnectionResult,
  GatewaySnapshot,
  GatewayStatusView,
  GatewayUsageReport,
  HarnessGatewayRouting,
  KeyCheckEntryView,
  ModelListResult,
  PrecedenceApplyResult,
  PrecedenceSetResult,
} from '../types.js';

export interface CreateAIGatewayOptions {
  machineId: string;
  homeDir?: string;
  upstreamBaseUrl?: string;
  port?: number;
  userPiModelsPath?: string;
  log?: (line: string) => void;
  /** Override the default 5000 ms timeout for saved-key validation probes. */
  keyCheckTimeoutMs?: number;
  /** Override the default 5000 ms timeout for one connection usage read. */
  usageTimeoutMs?: number;
  /** Test seam for the raw opencode-go catalog source. */
  fetchRawModelCatalog?: () => Promise<OpencodeProviderModel[]>;
  /** Test seam for the bundled Pi gateway model definitions; used on an id match and as the empty-live fallback. */
  loadPiGatewayModelDefinitions?: () => Promise<PiGatewayModelDefinition[]>;
  /** Test seam for the static DeepSeek gateway model definitions; used on an id match and as the empty-live fallback. */
  loadDeepseekGatewayModelDefinitions?: () => Promise<DeepseekGatewayModelDefinition[]>;
}

export interface AIGatewayRuntime {
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Re-fetch the OpenCode catalog, reload the gateway model definitions,
   * rewrite the Pi gateway models file and DeepSeek patch, and republish
   * routing. It does nothing unless the runtime is ready and never rejects.
   */
  refreshModelCatalog(): Promise<void>;
  getStatus(): GatewayStatusView;
  getRouting(): HarnessGatewayRouting | undefined;
  getPiModelsPath(): string;
  getOpencodeModels(): readonly OpencodeProviderModel[];
  getSnapshot(): GatewaySnapshot;
  /** Read current usage for every saved connection, grouped by provider. */
  getUsage(input?: { signal?: AbortSignal }): Promise<GatewayUsageReport>;
  listModels(): Promise<ModelListResult>;
  createConnection(input: ConnectionCreateInput): Promise<ConnectionView>;
  renameConnection(input: ConnectionRenameInput): Promise<ConnectionView>;
  replaceConnectionKey(input: ConnectionReplaceKeyInput): Promise<ConnectionView>;
  setConnectionEnabled(input: ConnectionSetEnabledInput): Promise<ConnectionView>;
  deleteConnection(input: ConnectionDeleteInput): Promise<DeleteConnectionResult>;
  setPrecedence(input: PrecedenceSetInput): Promise<PrecedenceSetResult>;
  applyPrecedence(input: PrecedenceApplyInput): Promise<PrecedenceApplyResult>;
  checkConnectionKey(input: { id: string }): Promise<KeyCheckEntryView | null>;
  subscribe(listener: (event: AIGatewayPushEvent) => void): () => void;
}

const DEFAULT_UPSTREAM_BASE_URL = 'https://opencode.ai/inference/go';

interface InFlightKeyCheck {
  promise: Promise<KeyCheckEntryView | null>;
  controller: AbortController;
  generation: number;
  lifecycle: number;
  apiKey: string;
}

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function cloneKeyCheck(entry: KeyCheckEntryView): KeyCheckEntryView {
  return { ...entry };
}

interface RuntimeTarget {
  handle: ProxyServerHandle;
  token: string;
}

interface CatalogResult {
  groups: ModelGroup[];
  raw: OpencodeProviderModel[];
  warning?: string;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function normalizeApplyTargets(rawTargets: string[]): string[] {
  const targets: string[] = [];
  for (const rawTarget of rawTargets) {
    const target = toPrecedenceModelId(rawTarget);
    if (!target) {
      throw new AIGatewayError('validation_error', 'Target model is required');
    }
    targets.push(target);
  }
  return targets;
}

function assertApplyTargetsDistinct(sourceBaseModel: string, targets: string[]): void {
  if (new Set(targets).size !== targets.length) {
    throw new AIGatewayError('validation_error', 'Target models must be unique');
  }
  if (targets.includes(sourceBaseModel)) {
    throw new AIGatewayError('validation_error', 'Target models must not include the source model');
  }
}

function assertApplyCatalogModels(
  catalogBaseModels: Set<string>,
  sourceBaseModel: string,
  targets: string[]
): void {
  if (!catalogBaseModels.has(sourceBaseModel)) {
    throw new AIGatewayError('validation_error', 'Source model is not in the model catalog');
  }
  for (const target of targets) {
    if (!catalogBaseModels.has(target)) {
      throw new AIGatewayError(
        'validation_error',
        `Target model ${target} is not in the model catalog`
      );
    }
  }
}

function assertApplySourceOrder(
  draft: StoredConfig,
  sourceBaseModel: string,
  sourceConnectionIds: string[]
): string[] {
  const validatedSource = assertValidPrecedenceConnections(sourceConnectionIds, draft.connections);
  if (validatedSource.length === 0) {
    throw new AIGatewayError(
      'validation_error',
      'Source precedence requires at least one connection'
    );
  }
  const storedSource = draft.precedence[sourceBaseModel] ?? [];
  if (!sameOrder(storedSource, validatedSource)) {
    throw new AIGatewayError(
      'validation_error',
      'Source model precedence changed. Review the current order and try again.'
    );
  }
  return validatedSource;
}

interface ApplyPrecedenceOutcome {
  changed: { baseModel: string; removedIds: string[] }[];
  updatedBaseModels: string[];
}

function applyPrecedenceInDraft(
  draft: StoredConfig,
  sourceBaseModel: string,
  sourceConnectionIds: string[],
  targets: string[]
): ApplyPrecedenceOutcome {
  const validatedSource = assertApplySourceOrder(draft, sourceBaseModel, sourceConnectionIds);
  const outcome: ApplyPrecedenceOutcome = { changed: [], updatedBaseModels: [] };
  for (const target of targets) {
    const previous = draft.precedence[target] ?? [];
    if (sameOrder(previous, validatedSource)) continue;
    draft.precedence[target] = [...validatedSource];
    outcome.changed.push({
      baseModel: target,
      removedIds: previous.filter((id) => !validatedSource.includes(id)),
    });
    outcome.updatedBaseModels.push(target);
  }
  return outcome;
}

function sanitizeStartError(error: unknown, token?: string): string {
  let message = errorMessageOf(error).trim() || 'AI Gateway failed to start';
  if (token) message = message.split(token).join('[redacted]');
  return message;
}

function gatewayStatusKey(status: GatewayStatusView): string {
  if (status.state === 'ready') return `ready:${status.port}`;
  if (status.state === 'error') return `error:${status.message}`;
  return 'stopped';
}

const defaultCatalogDeps: Pick<CLIAgentServiceDeps, 'spawn' | 'kill'> = {
  spawn,
  kill: (pid, signal) => process.kill(pid, signal),
};

// fallow-ignore-next-line complexity
export function createAIGateway(options: CreateAIGatewayOptions): AIGatewayRuntime {
  const homeDir = options.homeDir ?? homedir();
  const configPath = aiGatewayConfigPath(options.machineId, homeDir);
  const tokenPath = aiGatewayTokenPath(options.machineId, homeDir);
  const piModelsPath = aiGatewayPiModelsPath(options.machineId, homeDir);
  const userPiModelsPath = options.userPiModelsPath ?? join(homeDir, '.pi', 'agent', 'models.json');
  const log = options.log ?? ((line: string) => console.log(line));

  const store = new AIGatewayConfigStore(configPath);
  const state = new AIGatewayRoutingState();
  const traffic = new AIGatewayTrafficState();
  const keyRotations = new AIGatewayKeyRotationState();
  const upstream = new NodeHttpUpstream(options.upstreamBaseUrl ?? DEFAULT_UPSTREAM_BASE_URL);
  const usageProviders = createUsageProviderRegistry(upstream);
  const keyCheckTimeoutMs = normalizeTimeoutMs(
    options.keyCheckTimeoutMs,
    DEFAULT_KEY_CHECK_TIMEOUT_MS
  );
  const usageTimeoutMs = normalizeTimeoutMs(options.usageTimeoutMs, DEFAULT_USAGE_TIMEOUT_MS);
  const keyChecks = new Map<string, KeyCheckEntryView>();
  const inFlightChecks = new Map<string, InFlightKeyCheck>();
  const keyCheckGenerations = new Map<string, number>();
  let keyCheckLifecycle = 0;
  const listeners = new Set<(event: AIGatewayPushEvent) => void>();

  let status: GatewayStatusView = { state: 'stopped' };
  let proxyHandle: ProxyServerHandle | undefined;
  let token: string | undefined;
  let activeRouting: HarnessGatewayRouting | undefined;
  let startPromise: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;
  let catalogPromise: Promise<CatalogResult> | undefined;
  let catalogGeneration = 0;
  let opencodeModels: OpencodeProviderModel[] = [];
  let deepseekModels: DeepseekGatewayModelDefinition[] = [];
  let deepseekPatchPath: string | undefined;

  function emit(event: AIGatewayPushEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        log('[ai-gateway] event listener failed');
      }
    }
  }

  function emitKeyCheck(connectionId: string, check: KeyCheckEntryView | null): void {
    emit({
      name: 'aiGateway.keyCheck',
      data: { connectionId, check: check ? cloneKeyCheck(check) : null },
    });
  }

  function clearKeyCheck(connectionId: string): void {
    keyCheckGenerations.set(connectionId, (keyCheckGenerations.get(connectionId) ?? 0) + 1);
    const inFlight = inFlightChecks.get(connectionId);
    if (inFlight) inFlight.controller.abort();
    inFlightChecks.delete(connectionId);
    keyChecks.delete(connectionId);
    emitKeyCheck(connectionId, null);
  }

  function abortAllKeyChecks(): void {
    keyCheckLifecycle += 1;
    for (const inFlight of inFlightChecks.values()) {
      inFlight.controller.abort();
    }
    inFlightChecks.clear();
    keyChecks.clear();
    keyCheckGenerations.clear();
  }

  // fallow-ignore-next-line complexity
  async function runKeyCheck(ctx: {
    connectionId: string;
    apiKey: string;
    startedAt: string;
    generation: number;
    lifecycle: number;
    controller: AbortController;
  }): Promise<KeyCheckEntryView | null> {
    try {
      const probe = await upstream.probeUsage(ctx.apiKey, {
        signal: ctx.controller.signal,
        timeoutMs: keyCheckTimeoutMs,
      });
      if (
        ctx.generation !== (keyCheckGenerations.get(ctx.connectionId) ?? 0) ||
        ctx.lifecycle !== keyCheckLifecycle
      ) {
        return null;
      }
      const current = store
        .getSnapshot()
        .connections.find((entry) => entry.id === ctx.connectionId);
      if (!current || current.apiKey !== ctx.apiKey) return null;
      const result = classifyKeyCheck({ probe, timeoutMs: keyCheckTimeoutMs, now: Date.now() });
      if (!result) return null;
      if (
        ctx.generation !== (keyCheckGenerations.get(ctx.connectionId) ?? 0) ||
        ctx.lifecycle !== keyCheckLifecycle
      ) {
        return null;
      }
      const finalEntry: KeyCheckEntryView = {
        connectionId: ctx.connectionId,
        status: result.status,
        startedAt: ctx.startedAt,
        checkedAt: new Date().toISOString(),
        ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
      };
      keyChecks.set(ctx.connectionId, finalEntry);
      emitKeyCheck(ctx.connectionId, finalEntry);
      return cloneKeyCheck(finalEntry);
    } catch {
      return null;
    } finally {
      const inFlight = inFlightChecks.get(ctx.connectionId);
      if (
        inFlight &&
        inFlight.generation === ctx.generation &&
        inFlight.lifecycle === ctx.lifecycle &&
        inFlight.controller === ctx.controller
      ) {
        inFlightChecks.delete(ctx.connectionId);
      }
    }
  }

  function checkConnectionKey(input: { id: string }): Promise<KeyCheckEntryView | null> {
    const existing = inFlightChecks.get(input.id);
    if (existing) return existing.promise;
    let connection: StoredConnection;
    try {
      connection = requireConnection(store.getSnapshot(), input.id);
    } catch (error) {
      return Promise.reject(error);
    }
    const generation = (keyCheckGenerations.get(connection.id) ?? 0) + 1;
    keyCheckGenerations.set(connection.id, generation);
    const controller = new AbortController();
    const startedAt = new Date().toISOString();
    const checking: KeyCheckEntryView = {
      connectionId: connection.id,
      status: 'checking',
      startedAt,
    };
    keyChecks.set(connection.id, checking);
    const lifecycle = keyCheckLifecycle;
    const apiKey = connection.apiKey;
    const promise = runKeyCheck({
      connectionId: connection.id,
      apiKey,
      startedAt,
      generation,
      lifecycle,
      controller,
    });
    inFlightChecks.set(connection.id, { promise, controller, generation, lifecycle, apiKey });
    emitKeyCheck(connection.id, checking);
    return promise;
  }

  async function moveConnectionToBottom(
    model: string,
    connectionId: string
  ): Promise<{ changed: boolean; inList: boolean }> {
    let inList = false;
    let changed = false;
    await store.mutate((draft) => {
      const result = moveConnectionToBottomInDraft(draft, model, connectionId);
      inList = result.inList;
      changed = result.changed;
    });
    if (changed) {
      emit({ name: 'aiGateway.configChanged', data: {} });
    }
    return { inList, changed };
  }

  function setStatus(next: GatewayStatusView): void {
    if (gatewayStatusKey(status) === gatewayStatusKey(next)) return;
    status = next;
    emit({ name: 'aiGateway.gatewayStatus', data: next });
  }

  function getStatus(): GatewayStatusView {
    return { ...status };
  }

  function isEnabled(): boolean {
    return store.getSnapshot().connections.length > 0;
  }

  function getRouting(): HarnessGatewayRouting | undefined {
    if (status.state !== 'ready' || !proxyHandle || !token || !isEnabled()) return undefined;
    return { baseUrl: `http://127.0.0.1:${proxyHandle.port}`, token };
  }

  function clearActiveRoutingIfOwned(): void {
    if (!activeRouting) return;
    const clearedToken = activeRouting.token;
    activeRouting = undefined;
    if (getActiveAIGatewayRouting()?.token === clearedToken) {
      setActiveAIGatewayRouting(undefined);
    }
  }

  function syncActivation(): void {
    if (status.state !== 'ready' || !proxyHandle || !token) {
      clearActiveRoutingIfOwned();
      setActiveAIGatewayAvailability({ ready: false, enabled: false });
      return;
    }
    if (!isEnabled()) {
      clearActiveRoutingIfOwned();
      setActiveAIGatewayAvailability({ ready: true, enabled: false });
      return;
    }
    const routing: HarnessGatewayRouting = {
      baseUrl: `http://127.0.0.1:${proxyHandle.port}`,
      token,
    };
    activeRouting = routing;
    setActiveAIGatewayRouting(routing, piModelsPath, opencodeModels, {
      ...(deepseekPatchPath ? { patchPath: deepseekPatchPath } : {}),
      models: deepseekModels,
    });
    setActiveAIGatewayAvailability({ ready: true, enabled: true });
  }

  async function start(): Promise<void> {
    if (status.state === 'ready') return;
    if (startPromise) return startPromise;
    startPromise = (async () => {
      let pendingProxy: ProxyServerHandle | undefined;
      let rotatedToken: string | undefined;
      try {
        await store.load();
        await loadCatalog();
        rotatedToken = await rotateAIGatewayToken(tokenPath);
        const port = resolveAIGatewayPort(options.port);
        state.reset();
        traffic.reset();
        keyRotations.reset();
        abortAllKeyChecks();
        pendingProxy = await createAIGatewayProxyServer({
          token: rotatedToken,
          upstream,
          getConfig: () => store.getSnapshot(),
          getUsage: (input) => getUsage(input),
          state,
          traffic,
          keyRotations,
          moveConnectionToBottom,
          emit,
          log,
          port,
        });
        const routing: HarnessGatewayRouting = {
          baseUrl: `http://127.0.0.1:${pendingProxy.port}`,
          token: rotatedToken,
        };
        const loadGatewayModels =
          options.loadPiGatewayModelDefinitions ?? loadPiGatewayModelDefinitions;
        const gatewayModels = buildPiGatewayModelDefinitions({
          liveModels: opencodeModels,
          bundled: await loadGatewayModels(),
        });
        if (gatewayModels.length === 0) {
          throw new Error('AI Gateway Pi model definitions are unavailable');
        }
        await writePiGatewayModels({
          userModelsPath: userPiModelsPath,
          targetPath: piModelsPath,
          routing,
          gatewayModels,
        });
        const deepseekDefinitions = await loadDeepseekDefinitions(opencodeModels);
        await applyDeepseekState(routing, deepseekDefinitions, 'clear');
        token = rotatedToken;
        proxyHandle = pendingProxy;
        setStatus({ state: 'ready', port: pendingProxy.port });
        syncActivation();
      } catch (error) {
        if (pendingProxy) {
          await pendingProxy.stop().catch(() => undefined);
        }
        const message = sanitizeStartError(error, rotatedToken);
        token = undefined;
        clearActiveRoutingIfOwned();
        setActiveAIGatewayAvailability({ ready: false, enabled: false });
        traffic.reset();
        keyRotations.reset();
        abortAllKeyChecks();
        proxyHandle = undefined;
        log(`[ai-gateway] start failed: ${message}`);
        setStatus({ state: 'error', message });
        throw new Error(message);
      }
    })();
    try {
      await startPromise;
    } finally {
      startPromise = undefined;
    }
  }

  async function stop(): Promise<void> {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      const handle = proxyHandle;
      proxyHandle = undefined;
      if (handle) {
        await handle.stop().catch((error: unknown) => {
          log(`[ai-gateway] stop failed: ${sanitizeStartError(error, token)}`);
        });
      }
      state.reset();
      traffic.reset();
      keyRotations.reset();
      abortAllKeyChecks();
      clearActiveRoutingIfOwned();
      token = undefined;
      catalogPromise = undefined;
      catalogGeneration += 1;
      opencodeModels = [];
      setActiveAIGatewayAvailability({ ready: false, enabled: false });
      setStatus({ state: 'stopped' });
    })();
    try {
      await stopPromise;
    } finally {
      stopPromise = undefined;
    }
  }

  function getSnapshot(): GatewaySnapshot {
    const config = store.getSnapshot();
    const now = Date.now();
    const connections = config.connections.map((connection) => store.toConnectionView(connection));
    const statuses = connections.map((view) => state.getStatus(view.id, now));
    return {
      gateway: getStatus(),
      enabled: isEnabled(),
      connections,
      statuses,
      failoverEvents: state.listFailoverEvents(),
      traffic: traffic.getView(),
      keyRotations: keyRotations.getView(),
      keyChecks: [...keyChecks.values()].map(cloneKeyCheck),
    };
  }

  async function getUsage(input: { signal?: AbortSignal } = {}): Promise<GatewayUsageReport> {
    return collectGatewayUsage({
      connections: store.getSnapshot().connections,
      registry: usageProviders,
      timeoutMs: usageTimeoutMs,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  function readyRuntimeTarget(): RuntimeTarget | undefined {
    if (status.state !== 'ready' || !proxyHandle || !token) return undefined;
    return { handle: proxyHandle, token };
  }

  function isSameRuntimeTarget(target: RuntimeTarget): boolean {
    return status.state === 'ready' && proxyHandle === target.handle && token === target.token;
  }

  async function loadBundledPiModels(): Promise<PiGatewayModelDefinition[]> {
    const loader = options.loadPiGatewayModelDefinitions ?? loadPiGatewayModelDefinitions;
    try {
      return await loader();
    } catch (error) {
      log(`[ai-gateway] Pi gateway model definitions failed: ${errorMessageOf(error)}`);
      return [];
    }
  }

  async function writePiModelsSafely(
    routing: HarnessGatewayRouting,
    gatewayModels: readonly PiGatewayModelDefinition[]
  ): Promise<void> {
    try {
      await writePiGatewayModels({
        userModelsPath: userPiModelsPath,
        targetPath: piModelsPath,
        routing,
        gatewayModels,
      });
    } catch (error) {
      log(`[ai-gateway] Pi gateway models file refresh failed: ${errorMessageOf(error)}`);
    }
  }

  async function loadDeepseekDefinitions(
    liveModels: readonly OpencodeProviderModel[]
  ): Promise<DeepseekGatewayModelDefinition[]> {
    const loader =
      options.loadDeepseekGatewayModelDefinitions ?? loadDeepseekGatewayModelDefinitions;
    let bundled: DeepseekGatewayModelDefinition[] = [];
    try {
      bundled = await loader();
    } catch (error) {
      log(`[ai-gateway] DeepSeek gateway model definitions failed: ${errorMessageOf(error)}`);
    }
    return buildDeepseekGatewayModelDefinitions({ liveModels, bundled });
  }

  async function clearDeepseekState(targetPath: string): Promise<void> {
    deepseekModels = [];
    deepseekPatchPath = undefined;
    await fs.rm(targetPath, { force: true }).catch(() => undefined);
  }

  /**
   * Write the DeepSeek patch and update `deepseekModels`/`deepseekPatchPath`.
   * Empty definitions clear state and remove the patch. On a write failure,
   * `'clear'` removes the stale file and clears state; `'preserve'` keeps the
   * previous state and patch path in place.
   */
  async function applyDeepseekState(
    routing: HarnessGatewayRouting,
    definitions: readonly DeepseekGatewayModelDefinition[],
    onWriteFailure: 'clear' | 'preserve'
  ): Promise<void> {
    const target = aiGatewayDeepseekPatchPath(options.machineId, homeDir);
    if (definitions.length === 0) {
      await clearDeepseekState(target);
      return;
    }
    try {
      await writeDeepseekGatewayPatch({ targetPath: target, routing, models: definitions });
      deepseekModels = [...definitions];
      deepseekPatchPath = target;
    } catch (error) {
      log(`[ai-gateway] DeepSeek gateway patch write failed: ${errorMessageOf(error)}`);
      if (onWriteFailure === 'clear') await clearDeepseekState(target);
    }
  }

  async function refreshPiDeclarations(
    target: RuntimeTarget,
    routing: HarnessGatewayRouting,
    rawCatalog: readonly OpencodeProviderModel[]
  ): Promise<boolean> {
    const bundledPiModels = await loadBundledPiModels();
    if (!isSameRuntimeTarget(target)) return false;
    const gatewayModels = buildPiGatewayModelDefinitions({
      liveModels: rawCatalog,
      bundled: bundledPiModels,
    });
    if (gatewayModels.length === 0) {
      log('[ai-gateway] AI Gateway Pi model definitions are unavailable.');
    } else {
      await writePiModelsSafely(routing, gatewayModels);
    }
    return isSameRuntimeTarget(target);
  }

  /** Reload and rewrite both harness declarations; false when the runtime target moved. */
  async function refreshGatewayDeclarations(
    target: RuntimeTarget,
    rawCatalog: readonly OpencodeProviderModel[]
  ): Promise<boolean> {
    const routing: HarnessGatewayRouting = {
      baseUrl: `http://127.0.0.1:${target.handle.port}`,
      token: target.token,
    };
    const deepseekDefinitions = await loadDeepseekDefinitions(rawCatalog);
    if (!isSameRuntimeTarget(target)) return false;
    await applyDeepseekState(routing, deepseekDefinitions, 'preserve');
    if (!isSameRuntimeTarget(target)) return false;
    return refreshPiDeclarations(target, routing, rawCatalog);
  }

  async function refreshModelCatalog(): Promise<void> {
    const target = readyRuntimeTarget();
    if (!target) return;
    catalogPromise = undefined;
    catalogGeneration += 1;
    const catalog = await loadCatalog();
    if (!isSameRuntimeTarget(target)) return;
    if (!(await refreshGatewayDeclarations(target, catalog.raw))) return;
    syncActivation();
  }

  /** Store the fetched models only while no stop or manual refresh discarded this fetch. */
  function setCatalogModelsIfCurrent(generation: number, models: OpencodeProviderModel[]): void {
    if (generation === catalogGeneration) opencodeModels = models;
  }

  function loadCatalog(): Promise<CatalogResult> {
    if (!catalogPromise) {
      const generation = catalogGeneration;
      catalogPromise = (async () => {
        try {
          const fetchRaw =
            options.fetchRawModelCatalog ??
            (() => fetchOpencodeRawModelCatalog(defaultCatalogDeps, process.cwd()));
          const raw = await fetchRaw();
          setCatalogModelsIfCurrent(generation, [...raw]);
          const groups = groupOpencodeGoModels(raw);
          if (groups.length === 0) {
            log('[ai-gateway] OpenCode model catalog is unavailable.');
            return { groups: [], raw, warning: 'OpenCode model catalog is unavailable.' };
          }
          return { groups, raw };
        } catch (error) {
          setCatalogModelsIfCurrent(generation, []);
          log(`[ai-gateway] OpenCode model catalog failed: ${errorMessageOf(error)}`);
          return { groups: [], raw: [], warning: 'OpenCode model catalog is unavailable.' };
        }
      })();
    }
    return catalogPromise;
  }

  async function listModels(): Promise<ModelListResult> {
    const catalog = await loadCatalog();
    const config = store.getSnapshot();
    const models = catalog.groups.map((group) => ({
      baseModel: group.baseModel,
      model: group.model,
      variants: [...group.variants],
      connectionIds: [...(config.precedence[group.baseModel] ?? [])],
    }));
    return catalog.warning ? { models, warning: catalog.warning } : { models };
  }

  async function mutateAndEmit(
    fn: (draft: StoredConfig) => void,
    afterCommit?: () => void
  ): Promise<StoredConfig> {
    const result = await store.mutate(fn);
    afterCommit?.();
    syncActivation();
    emit({ name: 'aiGateway.configChanged', data: {} });
    return result;
  }

  function requireConnection(config: StoredConfig, id: string): StoredConnection {
    const connection = config.connections.find((entry) => entry.id === id);
    if (!connection) {
      throw new AIGatewayError('not_found', 'Connection not found');
    }
    return connection;
  }

  async function createConnection(input: ConnectionCreateInput): Promise<ConnectionView> {
    const id = randomUUID();
    const timestamp = new Date().toISOString();
    const snapshot = await mutateAndEmit((draft) => {
      const label = assertValidLabel(input.label, draft.connections);
      const apiKey = assertValidApiKey(input.apiKey);
      draft.connections.push({
        id,
        label,
        apiKey,
        enabled: true,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    });
    return store.toConnectionView(requireConnection(snapshot, id));
  }

  async function renameConnection(input: ConnectionRenameInput): Promise<ConnectionView> {
    const snapshot = await mutateAndEmit((draft) => {
      const connection = requireConnection(draft, input.id);
      const label = assertValidLabel(input.label, draft.connections, connection.id);
      connection.label = label;
      connection.updatedAt = new Date().toISOString();
    });
    return store.toConnectionView(requireConnection(snapshot, input.id));
  }

  async function replaceConnectionKey(input: ConnectionReplaceKeyInput): Promise<ConnectionView> {
    const existing = requireConnection(store.getSnapshot(), input.id);
    const nextApiKey = assertValidApiKey(input.apiKey);
    const before = state.getStatus(existing.id, Date.now());
    clearKeyCheck(existing.id);
    const clearedGeneration = keyCheckGenerations.get(existing.id) ?? 0;
    const snapshot = await mutateAndEmit(
      (draft) => {
        const connection = requireConnection(draft, input.id);
        connection.apiKey = nextApiKey;
        connection.updatedAt = new Date().toISOString();
      },
      () => {
        if ((keyCheckGenerations.get(existing.id) ?? 0) !== clearedGeneration) {
          clearKeyCheck(existing.id);
        }
      }
    );
    const updated = requireConnection(snapshot, input.id);
    const updatedView = store.toConnectionView(updated);
    state.clearConnectionFailure(updated.id);
    const after = state.getStatus(updated.id, Date.now());
    if (!connectionStatusEquals(before, after)) {
      emit({ name: 'aiGateway.connectionStatus', data: after });
    }
    return updatedView;
  }

  async function setConnectionEnabled(input: ConnectionSetEnabledInput): Promise<ConnectionView> {
    const snapshot = await mutateAndEmit((draft) => {
      const connection = requireConnection(draft, input.id);
      connection.enabled = input.enabled;
      connection.updatedAt = new Date().toISOString();
    });
    if (!input.enabled) {
      state.invalidateConnection(input.id);
    }
    return store.toConnectionView(requireConnection(snapshot, input.id));
  }

  async function deleteConnection(input: ConnectionDeleteInput): Promise<DeleteConnectionResult> {
    requireConnection(store.getSnapshot(), input.id);
    clearKeyCheck(input.id);
    const clearedGeneration = keyCheckGenerations.get(input.id) ?? 0;
    await mutateAndEmit(
      (draft) => {
        const removed = removeConnectionFromDraft(draft, input.id);
        if (!removed) throw new AIGatewayError('not_found', 'Connection not found');
      },
      () => {
        if ((keyCheckGenerations.get(input.id) ?? 0) !== clearedGeneration) {
          clearKeyCheck(input.id);
        }
      }
    );
    state.forgetConnection(input.id);
    return { deleted: true };
  }

  async function setPrecedence(input: PrecedenceSetInput): Promise<PrecedenceSetResult> {
    const baseModel = toPrecedenceModelId(input.model);
    if (!baseModel) {
      throw new AIGatewayError('validation_error', 'Model is required');
    }
    let validatedIds: string[] = [];
    let removedIds: string[] = [];
    await mutateAndEmit((draft) => {
      validatedIds = assertValidPrecedenceConnections(input.connectionIds, draft.connections);
      const previous = draft.precedence[baseModel] ?? [];
      removedIds = previous.filter((id) => !validatedIds.includes(id));
      draft.precedence[baseModel] = [...validatedIds];
    });
    for (const id of removedIds) {
      state.invalidateModelPin(baseModel, id);
    }
    return { model: baseModel, connectionIds: [...validatedIds] };
  }

  async function applyPrecedence(input: PrecedenceApplyInput): Promise<PrecedenceApplyResult> {
    const sourceBaseModel = toPrecedenceModelId(input.sourceBaseModel);
    if (!sourceBaseModel) {
      throw new AIGatewayError('validation_error', 'Source model is required');
    }
    const targets = normalizeApplyTargets(input.targetBaseModels);
    assertApplyTargetsDistinct(sourceBaseModel, targets);
    const catalog = await loadCatalog();
    const catalogBaseModels = new Set(catalog.groups.map((group) => group.baseModel));
    assertApplyCatalogModels(catalogBaseModels, sourceBaseModel, targets);

    let outcome: ApplyPrecedenceOutcome = { changed: [], updatedBaseModels: [] };
    await mutateAndEmit((draft) => {
      outcome = applyPrecedenceInDraft(draft, sourceBaseModel, input.sourceConnectionIds, targets);
    });
    for (const change of outcome.changed) {
      for (const id of change.removedIds) {
        state.invalidateModelPin(change.baseModel, id);
      }
    }
    return { sourceBaseModel, updatedBaseModels: outcome.updatedBaseModels };
  }

  function subscribe(listener: (event: AIGatewayPushEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    start,
    stop,
    refreshModelCatalog,
    getStatus,
    getRouting,
    getPiModelsPath: () => piModelsPath,
    getOpencodeModels: () => [...opencodeModels],
    getSnapshot,
    getUsage,
    listModels,
    createConnection,
    renameConnection,
    replaceConnectionKey,
    setConnectionEnabled,
    deleteConnection,
    setPrecedence,
    applyPrecedence,
    checkConnectionKey,
    subscribe,
  };
}
