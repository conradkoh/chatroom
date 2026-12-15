import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { getActiveAiGatewayRouting, setActiveAiGatewayRouting } from './active-routing.js';
import { groupOpencodeGoModels, toPrecedenceModelId } from './model-catalog.js';
import type { ModelGroup } from './model-catalog.js';
import { createAiGatewayProxyServer } from './proxy.js';
import type { ProxyServerHandle } from './proxy.js';
import { AiGatewayRoutingState, connectionStatusEquals } from './routing-state.js';
import { NodeHttpUpstream } from './upstream.js';
import type { CLIAgentServiceDeps } from '../../infrastructure/local/harness/services/base-cli-agent-service.js';
import { fetchOpencodeRawModelCatalog } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import type { OpencodeProviderModel } from '../../infrastructure/local/harness/services/opencode-sdk/opencode-model-catalog.js';
import { AiGatewayConfigStore, removeConnectionFromDraft } from '../config/file-store.js';
import { aiGatewayConfigPath, aiGatewayPiModelsPath, aiGatewayTokenPath } from '../config/paths.js';
import { resolveAiGatewayPort } from '../config/port.js';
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
  PrecedenceSetInput,
  StoredConfig,
  StoredConnection,
} from '../config/schema.js';
import { rotateAiGatewayToken } from '../config/token.js';
import { AiGatewayError } from '../errors.js';
import { loadPiGatewayModelDefinitions, writePiGatewayModels } from '../harness/pi-routing.js';
import type { PiGatewayModelDefinition } from '../harness/pi-routing.js';
import type {
  AiGatewayPushEvent,
  ConnectionView,
  DeleteConnectionResult,
  GatewaySnapshot,
  GatewayStatusView,
  HarnessGatewayRouting,
  ModelListResult,
  PrecedenceSetResult,
} from '../types.js';

export interface CreateAiGatewayOptions {
  machineId: string;
  homeDir?: string;
  upstreamBaseUrl?: string;
  port?: number;
  userPiModelsPath?: string;
  log?: (line: string) => void;
  /** Test seam for the raw opencode-go catalog source. */
  fetchRawModelCatalog?: () => Promise<OpencodeProviderModel[]>;
  /** Test seam for the bundled Pi gateway model definitions. */
  loadPiGatewayModelDefinitions?: () => Promise<PiGatewayModelDefinition[]>;
}

export interface AiGatewayRuntime {
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): GatewayStatusView;
  getRouting(): HarnessGatewayRouting | undefined;
  getPiModelsPath(): string;
  getOpencodeModels(): readonly OpencodeProviderModel[];
  getSnapshot(): GatewaySnapshot;
  listModels(): Promise<ModelListResult>;
  createConnection(input: ConnectionCreateInput): Promise<ConnectionView>;
  renameConnection(input: ConnectionRenameInput): Promise<ConnectionView>;
  replaceConnectionKey(input: ConnectionReplaceKeyInput): Promise<ConnectionView>;
  setConnectionEnabled(input: ConnectionSetEnabledInput): Promise<ConnectionView>;
  deleteConnection(input: ConnectionDeleteInput): Promise<DeleteConnectionResult>;
  setPrecedence(input: PrecedenceSetInput): Promise<PrecedenceSetResult>;
  subscribe(listener: (event: AiGatewayPushEvent) => void): () => void;
}

const DEFAULT_UPSTREAM_BASE_URL = 'https://opencode.ai/inference/go';

interface CatalogResult {
  groups: ModelGroup[];
  raw: OpencodeProviderModel[];
  warning?: string;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

export function createAiGateway(options: CreateAiGatewayOptions): AiGatewayRuntime {
  const homeDir = options.homeDir ?? homedir();
  const configPath = aiGatewayConfigPath(options.machineId, homeDir);
  const tokenPath = aiGatewayTokenPath(options.machineId, homeDir);
  const piModelsPath = aiGatewayPiModelsPath(options.machineId, homeDir);
  const userPiModelsPath = options.userPiModelsPath ?? join(homeDir, '.pi', 'agent', 'models.json');
  const log = options.log ?? ((line: string) => console.log(line));

  const store = new AiGatewayConfigStore(configPath);
  const state = new AiGatewayRoutingState();
  const listeners = new Set<(event: AiGatewayPushEvent) => void>();

  let status: GatewayStatusView = { state: 'stopped' };
  let proxyHandle: ProxyServerHandle | undefined;
  let token: string | undefined;
  let startPromise: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;
  let catalogPromise: Promise<CatalogResult> | undefined;
  let opencodeModels: OpencodeProviderModel[] = [];

  function emit(event: AiGatewayPushEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        log('[ai-gateway] event listener failed');
      }
    }
  }

  function setStatus(next: GatewayStatusView): void {
    if (gatewayStatusKey(status) === gatewayStatusKey(next)) return;
    status = next;
    emit({ name: 'aiGateway.gatewayStatus', data: next });
  }

  function getStatus(): GatewayStatusView {
    return { ...status };
  }

  function getRouting(): HarnessGatewayRouting | undefined {
    if (status.state !== 'ready' || !token || !proxyHandle) return undefined;
    return { baseUrl: `http://127.0.0.1:${proxyHandle.port}`, token };
  }

  function clearActiveRoutingIfMatches(clearedToken: string | undefined): void {
    if (!clearedToken) return;
    const active = getActiveAiGatewayRouting();
    if (active?.token === clearedToken) {
      setActiveAiGatewayRouting(undefined);
    }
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
        rotatedToken = await rotateAiGatewayToken(tokenPath);
        const port = resolveAiGatewayPort(options.port);
        const upstream = new NodeHttpUpstream(options.upstreamBaseUrl ?? DEFAULT_UPSTREAM_BASE_URL);
        state.reset();
        pendingProxy = await createAiGatewayProxyServer({
          token: rotatedToken,
          upstream,
          getConfig: () => store.getSnapshot(),
          state,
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
        const gatewayModels = await loadGatewayModels();
        if (gatewayModels.length === 0) {
          throw new Error('AI Gateway Pi model definitions are unavailable');
        }
        await writePiGatewayModels({
          userModelsPath: userPiModelsPath,
          targetPath: piModelsPath,
          routing,
          gatewayModels,
        });
        token = rotatedToken;
        proxyHandle = pendingProxy;
        setStatus({ state: 'ready', port: pendingProxy.port });
      } catch (error) {
        if (pendingProxy) {
          await pendingProxy.stop().catch(() => undefined);
        }
        const message = sanitizeStartError(error, rotatedToken);
        token = undefined;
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
          log(`[ai-gateway] stop failed: ${sanitizeStartError(error)}`);
        });
      }
      const clearedToken = token;
      token = undefined;
      state.reset();
      clearActiveRoutingIfMatches(clearedToken);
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
      connections,
      statuses,
      failoverEvents: state.listFailoverEvents(),
    };
  }

  function loadCatalog(): Promise<CatalogResult> {
    if (!catalogPromise) {
      catalogPromise = (async () => {
        try {
          const fetchRaw =
            options.fetchRawModelCatalog ??
            (() => fetchOpencodeRawModelCatalog(defaultCatalogDeps, process.cwd()));
          const raw = await fetchRaw();
          opencodeModels = [...raw];
          const groups = groupOpencodeGoModels(raw);
          if (groups.length === 0) {
            log('[ai-gateway] OpenCode model catalog is unavailable.');
            return { groups: [], raw, warning: 'OpenCode model catalog is unavailable.' };
          }
          return { groups, raw };
        } catch (error) {
          opencodeModels = [];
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

  async function mutateAndEmit(fn: (draft: StoredConfig) => void): Promise<StoredConfig> {
    const result = await store.mutate(fn);
    emit({ name: 'aiGateway.configChanged', data: {} });
    return result;
  }

  function requireConnection(config: StoredConfig, id: string): StoredConnection {
    const connection = config.connections.find((entry) => entry.id === id);
    if (!connection) {
      throw new AiGatewayError('not_found', 'Connection not found');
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
    const before = state.getStatus(existing.id, Date.now());
    const snapshot = await mutateAndEmit((draft) => {
      const connection = requireConnection(draft, input.id);
      connection.apiKey = assertValidApiKey(input.apiKey);
      connection.updatedAt = new Date().toISOString();
    });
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
    await mutateAndEmit((draft) => {
      const removed = removeConnectionFromDraft(draft, input.id);
      if (!removed) throw new AiGatewayError('not_found', 'Connection not found');
    });
    state.forgetConnection(input.id);
    return { deleted: true };
  }

  async function setPrecedence(input: PrecedenceSetInput): Promise<PrecedenceSetResult> {
    const baseModel = toPrecedenceModelId(input.model);
    if (!baseModel) {
      throw new AiGatewayError('validation_error', 'Model is required');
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

  function subscribe(listener: (event: AiGatewayPushEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    start,
    stop,
    getStatus,
    getRouting,
    getPiModelsPath: () => piModelsPath,
    getOpencodeModels: () => [...opencodeModels],
    getSnapshot,
    listModels,
    createConnection,
    renameConnection,
    replaceConnectionKey,
    setConnectionEnabled,
    deleteConnection,
    setPrecedence,
    subscribe,
  };
}
