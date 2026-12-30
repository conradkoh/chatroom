/**
 * daemon-layers — builds granular Effect service layers from daemon bootstrap data.
 *
 * Provides daemonSessionToLayers(init) — flat-deps layer builder.
 */

import { Layer } from 'effect';

import { enqueueAgentLifecycleFact } from './agent-lifecycle-outbox-runtime.js';
import { createModelRefreshEnv } from './bridge/models-refresh-bridge.js';
import {
  DaemonAgentProcessManagerServiceLive,
  DaemonAgentProcessManagerCommandServiceLive,
  DaemonMachineServiceLive,
  AgentLifecycleOutboxServiceLive,
  DaemonSessionService,
  DaemonSpawningServiceLive,
} from './daemon-services.js';
import type { DaemonSessionInit } from './daemon-types.js';
import { BackendServiceLive } from '../../infrastructure/services/backend.js';
import { ClockServiceLive } from '../../infrastructure/services/clock.js';
import { FsServiceLive } from '../../infrastructure/services/fs.js';
import { ProcessServiceLive } from '../../infrastructure/services/process.js';
import type { GatewayModelCatalogPort } from '../domain/usecase/refresh-models.js';
import { ModelRefreshEnv } from '../domain/usecase/refresh-models.js';

/** Optional daemon-owned ports passed into the Effect layers. */
export interface DaemonLayerOptions {
  gateway?: GatewayModelCatalogPort | undefined;
}

/**
 * Build all daemon Effect service layers from flat bootstrap data.
 *
 * Provides:
 *   - BackendService       wrapping init.backend
 *   - ProcessService       using real process.kill
 *   - ClockService         using real Date.now / setTimeout
 *   - FsService            using real node:fs/promises.stat
 *   - DaemonMachineService wrapping init.machine
 *   - DaemonSpawningService wrapping init.spawning
 *   - DaemonAgentProcessManagerService wrapping init.agentProcessManager
 *   - ModelRefreshEnv          model-refresh state, catalog, and capability ports
 *   - WorkspaceService carried on DaemonSessionService (sole owner of workspace sync)
 *   - DaemonSessionService  carrying sessionId, machineId, config, agentServices
 */
export function daemonSessionToLayers(init: DaemonSessionInit, options?: DaemonLayerOptions) {
  return Layer.mergeAll(
    BackendServiceLive({
      mutation: (e, a) => init.backend.mutation(e, a),
      query: (e, a) => init.backend.query(e, a),
    }),
    ProcessServiceLive,
    ClockServiceLive,
    FsServiceLive,
    DaemonMachineServiceLive(init.machine),
    AgentLifecycleOutboxServiceLive(init.agentLifecycleOutbox, init.machineId),
    DaemonSpawningServiceLive(init.spawning),
    DaemonAgentProcessManagerServiceLive(init.agentProcessManager, init.agentProcessManagerService),
    DaemonAgentProcessManagerCommandServiceLive(init.agentProcessManagerService),
    Layer.succeed(ModelRefreshEnv, createModelRefreshEnv(init, options)),
    Layer.succeed(DaemonSessionService, {
      sessionId: init.sessionId,
      machineId: init.machineId,
      convexUrl: init.convexUrl,
      client: init.client,
      config: init.config,
      backend: init.backend,
      fs: init.fs,
      agentServices: init.agentServices,
      logger: init.logger,
      lastPushedModels: init.lastPushedModels,
      lastPushedHarnessFingerprint: init.lastPushedHarnessFingerprint,
      logEvent: init.logEvent,
      taskService: init.taskService,
      snapshots: init.snapshots,
      taskStateRepository: init.taskStateRepository,
      agentConfigRegistry: init.agentConfigRegistry,
      machineActionStream: init.machineActionStream,
      commandStreamHandlerSlot: init.commandStreamHandlerSlot,
      workspaceService: init.workspaceService,
      lifecycleOutbox: {
        enqueue: (fact) =>
          enqueueAgentLifecycleFact(init.agentLifecycleOutbox, init.machineId, fact),
      },
    })
  );
}
