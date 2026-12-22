import type { Layer } from 'effect';
import { Effect } from 'effect';

import { api } from '../../../api.js';
import type {
  CapabilitiesRefreshReportPort,
  RefreshCapabilitiesDeps,
} from '../../domain/usecase/refresh-capabilities.js';
import type {
  RefreshMachineCapabilitiesOutcome,
  RefreshMachineCapabilitiesDeps,
  StartBackgroundCapabilitiesDiscoveryDeps,
} from '../../domain/usecase/refresh-machine-capabilities.js';
import type {
  DaemonMutableStateService,
  DaemonSessionService,
  DaemonSessionServiceShape,
} from '../daemon-services.js';
import {
  refreshModelsEffect,
  startBackgroundModelDiscoveryEffect,
  type RefreshModelsOutcome,
} from '../models-refresh.js';

type CapabilitiesEffectLayer = Layer.Layer<
  DaemonSessionService | DaemonMutableStateService,
  never,
  never
>;

function mapOutcome(outcome: RefreshModelsOutcome): RefreshMachineCapabilitiesOutcome {
  switch (outcome.kind) {
    case 'pushed':
      return { kind: 'pushed', modelCounts: outcome.modelCounts };
    case 'skipped_no_changes':
      return { kind: 'skipped_no_changes' };
    case 'failed':
      return { kind: 'failed', message: outcome.message };
    case 'noop':
      return { kind: 'noop' };
    default: {
      const _exhaustive: never = outcome;
      return _exhaustive;
    }
  }
}

function createRefreshMachineCapabilitiesDeps(
  layer: CapabilitiesEffectLayer
): RefreshMachineCapabilitiesDeps {
  return {
    refresh: {
      refresh: async () =>
        mapOutcome(await Effect.runPromise(refreshModelsEffect.pipe(Effect.provide(layer)))),
    },
  };
}

export function createStartBackgroundCapabilitiesDiscoveryDeps(
  layer: CapabilitiesEffectLayer
): StartBackgroundCapabilitiesDiscoveryDeps {
  return {
    discovery: {
      start: () => {
        Effect.runFork(startBackgroundModelDiscoveryEffect.pipe(Effect.provide(layer)));
      },
    },
  };
}

/** Reports one capability refresh outcome; the adapter adds session and machine identity. */
function createCapabilitiesReportPort(
  session: DaemonSessionServiceShape
): CapabilitiesRefreshReportPort {
  return {
    reportCapabilitiesRefreshResult: (args) =>
      session.backend.mutation(api.machines.reportCapabilitiesRefreshResult, {
        sessionId: session.sessionId,
        machineId: session.machineId,
        ...args,
      }),
  };
}

/** Ports for the `daemon.refreshCapabilities` command use case. */
export function createRefreshCapabilitiesCommandDeps(
  layer: CapabilitiesEffectLayer,
  session: DaemonSessionServiceShape
): RefreshCapabilitiesDeps {
  return {
    capabilities: createRefreshMachineCapabilitiesDeps(layer).refresh,
    report: createCapabilitiesReportPort(session),
  };
}
