/**
 * Model-refresh composition — builds the `ModelRefreshEnv` port the refresh use case reads from the
 * daemon session, the machine registration module, and the generated api.
 */

import type { CatalogBackedHarness } from '@workspace/backend/src/domain/entities/harness/model-catalog.js';
import { LOCAL_DISCOVERY_ONLY_HARNESSES } from '@workspace/backend/src/domain/entities/harness/model-catalog.js';
import type { ConvexHttpClient } from 'convex/browser';
import type { FunctionReference } from 'convex/server';
import { Ref, Semaphore } from 'effect';

import { api } from '../../../api.js';
import { ensureMachineRegistered } from '../../../infrastructure/machine/index.js';
import type {
  GatewayModelCatalogPort,
  HarnessCatalogPort,
  ModelCapabilitiesBackendPort,
  ModelRefreshEnvShape,
} from '../../domain/usecase/refresh-models.js';
import type { DaemonSessionInit } from '../daemon-types.js';

/** A `listModels` catalog endpoint as invoked by the daemon (plain-string session id). */
type CatalogListModelsQuery = FunctionReference<'query', 'public', { sessionId: string }, string[]>;

/**
 * Endpoints for the server-curated harnesses. Claude is the only one left:
 * Codex models come from the machine's own Codex catalog (`codex-sdk-model-catalog.ts`), so there
 * is no Codex endpoint to fetch.
 *
 * Resolved lazily: `api` may be partially mocked in tests, and accessing a missing module at
 * import time would crash the daemon entry module. The generated refs carry convex-helpers'
 * branded session args; the daemon passes plain strings (server validators are `v.string()`), so
 * the refs are narrowed to the daemon's calling convention here.
 */
function getCatalogEndpoints(): Record<
  CatalogBackedHarness,
  { listModels: CatalogListModelsQuery } | undefined
> {
  const harnesses = api.harnesses;
  return {
    'claude-sdk': harnesses?.claudeSdk,
  } as unknown as Record<CatalogBackedHarness, { listModels: CatalogListModelsQuery } | undefined>;
}

/** Server model catalog port over the daemon's HTTP client. */
export function createHarnessCatalogPort(
  client: Pick<ConvexHttpClient, 'query'>,
  sessionId: string
): HarnessCatalogPort {
  return {
    harnesses() {
      const endpoints = getCatalogEndpoints();
      return (Object.keys(endpoints) as CatalogBackedHarness[]).filter(
        (harness) => endpoints[harness]?.listModels !== undefined
      );
    },
    queryModels(harness) {
      const endpoint = getCatalogEndpoints()[harness as CatalogBackedHarness]?.listModels;
      // Might be missing when `api` is partially mocked; the caller logs the rejection.
      if (!endpoint) throw new Error(`no server model catalog for ${harness}`);
      return client.query(endpoint, { sessionId });
    },
  };
}

/** Backend capability operations over the daemon session. */
function createCapabilitiesBackendPort(init: DaemonSessionInit): ModelCapabilitiesBackendPort {
  return {
    ensureMachineRegistered: async () => {
      const config = await ensureMachineRegistered();
      return {
        availableHarnesses: config.availableHarnesses,
        harnessVersions: config.harnessVersions as Record<string, unknown>,
      };
    },
    refreshCapabilities: (args) =>
      init.backend
        .mutation(api.machines.refreshCapabilities, {
          sessionId: init.sessionId,
          machineId: init.machineId,
          availableHarnesses: args.availableHarnesses,
          harnessVersions: args.harnessVersions,
          availableModels: args.availableModels,
        })
        .then((result) => result as { modelCounts?: Record<string, number> } | null | undefined),
  };
}

/** Optional ports supplied by the composition root that owns them. */
export interface ModelRefreshEnvOptions {
  gateway?: GatewayModelCatalogPort | undefined;
}

/** Builds the model-refresh environment for one daemon session. */
export function createModelRefreshEnv(
  init: DaemonSessionInit,
  options?: ModelRefreshEnvOptions
): ModelRefreshEnvShape {
  return {
    config: init.config
      ? {
          availableHarnesses: init.config.availableHarnesses,
          harnessVersions: init.config.harnessVersions as Record<string, unknown>,
        }
      : null,
    agentServices: init.agentServices,
    localDiscoveryOnlyHarnesses: new Set(LOCAL_DISCOVERY_ONLY_HARNESSES),
    catalog: createHarnessCatalogPort(init.client, init.sessionId),
    ...(options?.gateway ? { gateway: options.gateway } : {}),
    machine: createCapabilitiesBackendPort(init),
    state: {
      lastPushedModels: Ref.makeUnsafe(init.lastPushedModels),
      lastPushedHarnessFingerprint: Ref.makeUnsafe(init.lastPushedHarnessFingerprint),
      modelsRefreshLock: Semaphore.makeUnsafe(1),
      modelsPushLock: Semaphore.makeUnsafe(1),
    },
  };
}
