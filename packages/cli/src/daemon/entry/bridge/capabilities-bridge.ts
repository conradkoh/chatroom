import type { Layer } from 'effect';
import { Effect } from 'effect';

import type {
  RefreshMachineCapabilitiesOutcome,
  RefreshMachineCapabilitiesDeps,
  StartBackgroundCapabilitiesDiscoveryDeps,
} from '../../domain/usecase/refresh-machine-capabilities.js';
import type { DaemonMutableStateService, DaemonSessionService } from '../daemon-services.js';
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

export function createRefreshMachineCapabilitiesDeps(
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
