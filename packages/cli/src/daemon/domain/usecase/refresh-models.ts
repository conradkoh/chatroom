/**
 * Model refresh — re-discovers harness models and pushes capability updates to
 * the backend when the set has changed.
 *
 * The orchestrator reads one `ModelRefreshEnv` port: the machine config, the local harness model
 * sources, the server catalog, the local-discovery set, and the capability backend. The composition
 * root builds that port once and shares it across manual and background cycles.
 */

import type { Semaphore } from 'effect';
import { Context, Effect, Ref } from 'effect';

import { getErrorMessage } from '../../../utils/error-message.js';
import { formatTimestamp } from '../../../utils/format-timestamp.js';
import { harnessCapabilitiesFingerprint } from '../entities/harness-capabilities-fingerprint.js';

/** Outcome of a single `refreshModels` invocation (periodic tick or manual refresh). */
export type RefreshModelsOutcome =
  | { kind: 'noop' }
  | { kind: 'skipped_no_changes' }
  | {
      kind: 'pushed';
      snapshot: {
        lastPushedModels: Record<string, string[]>;
        lastPushedHarnessFingerprint: string;
      };
      /** Post-write-policy counts from the backend; absent against an old backend. */
      modelCounts?: Record<string, number> | undefined;
    }
  | { kind: 'failed'; message: string };

// ─── Ports ───────────────────────────────────────────────────────────────────

/** One harness's local model source. */
export interface HarnessModelSource {
  isInstalled(): Promise<boolean>;
  listModels(): Promise<string[]>;
}

/** Machine capability fields the refresh cycle reads and updates in place. */
export interface ModelRefreshConfig {
  availableHarnesses: string[];
  harnessVersions: Record<string, unknown>;
}

/** Server model catalog queries for the harnesses that have a catalog endpoint. */
export interface HarnessCatalogPort {
  /** Catalog-backed harness ids whose endpoint exists in this build. */
  harnesses(): readonly string[];
  /** Runs one model-list query for one catalog-backed harness. */
  queryModels(harness: string): Promise<string[]>;
}

/** Gateway model catalog refresh, run before harness discovery on a manual refresh. */
export interface GatewayModelCatalogPort {
  /** Re-fetch the gateway catalog and rewrite every harness gateway declaration. Never rejects. */
  refreshModelCatalog(): Promise<void>;
}

/** Backend capability operations the refresh cycle reads and writes. */
export interface ModelCapabilitiesBackendPort {
  /** Re-registers the machine and returns its fresh capability fields. */
  ensureMachineRegistered(): Promise<{
    availableHarnesses: string[];
    harnessVersions: Record<string, unknown>;
  }>;
  /** Pushes the capability snapshot; returns the post-write-policy counts when reported. */
  refreshCapabilities(args: {
    availableHarnesses: string[];
    harnessVersions: Record<string, unknown>;
    availableModels: Record<string, string[]>;
  }): Promise<{ modelCounts?: Record<string, number> | undefined } | null | undefined>;
}

/** Shared per-session refresh state: the last pushed snapshot and the two locks. */
export interface ModelRefreshState {
  lastPushedModels: Ref.Ref<Record<string, string[]> | null>;
  lastPushedHarnessFingerprint: Ref.Ref<string | null>;
  /** Held for one complete discovery cycle; acquisition order is cycle lock then push lock. */
  modelsRefreshLock: Semaphore.Semaphore;
  /** Held for every read → merge → push → commit of the model snapshot. */
  modelsPushLock: Semaphore.Semaphore;
}

/** Everything one model refresh cycle reads. Built once by the composition root. */
export interface ModelRefreshEnvShape {
  /** Machine config the cycle reads; mutated in place after registration. */
  config: ModelRefreshConfig | null;
  /** Installed harness model sources keyed by harness id. */
  agentServices: ReadonlyMap<string, HarnessModelSource>;
  /** Harness ids whose models come only from local discovery; a catalog must never replace them. */
  localDiscoveryOnlyHarnesses: ReadonlySet<string>;
  /** Server catalog queries for the catalog-backed harnesses. */
  catalog: HarnessCatalogPort;
  /** Gateway catalog refresh port; absent when no gateway runtime is wired. */
  gateway?: GatewayModelCatalogPort | undefined;
  /** Backend capability operations. */
  machine: ModelCapabilitiesBackendPort;
  /** Per-session refresh state. */
  state: ModelRefreshState;
}

export class ModelRefreshEnv extends Context.Service<ModelRefreshEnv, ModelRefreshEnvShape>()(
  'ModelRefreshEnv'
) {}

// ─── Local discovery ────────────────────────────────────────────────────────

/**
 * Discover available models from a single harness.
 * Returns installed=false when the harness is not present on the machine.
 */
// fallow-ignore-next-line unused-export
export async function discoverModelsForHarness(
  harness: string,
  service: HarnessModelSource
): Promise<{ harness: string; models: string[]; installed: boolean }> {
  const installed = await service.isInstalled();
  if (!installed) {
    return { harness, models: [], installed: false };
  }

  try {
    const models = await service.listModels();
    return { harness, models, installed: true };
  } catch (reason) {
    console.warn(
      JSON.stringify({
        event: 'discover-models-error',
        harness,
        reason: getErrorMessage(reason),
      })
    );
    return { harness, models: [], installed: true };
  }
}

/**
 * Discover available models from all installed remote agent services.
 * Non-critical: returns empty record on failure per harness.
 */
// fallow-ignore-next-line unused-export
export async function discoverModels(
  agentServices: ReadonlyMap<string, HarnessModelSource>
): Promise<Record<string, string[]>> {
  const results = await Promise.all(
    Array.from(agentServices.entries()).map(([harness, service]) =>
      discoverModelsForHarness(harness, service)
    )
  );

  const discovered: Record<string, string[]> = {};
  for (const result of results) {
    if (result.installed) {
      discovered[result.harness] = result.models;
    }
  }
  return discovered;
}

// ─── Server model catalog ────────────────────────────────────────────────────

/**
 * Fetch the server model catalog — one query per catalog-backed harness, run
 * concurrently. A failed query skips that harness so a backend hiccup never
 * blocks discovery; the harness then keeps its locally discovered result.
 */
// fallow-ignore-next-line unused-export
export async function fetchHarnessCatalog(
  catalog: HarnessCatalogPort
): Promise<Record<string, string[]>> {
  const entries = await Promise.all(
    catalog.harnesses().map(async (harness) => {
      try {
        return [harness, await catalog.queryModels(harness)] as const;
      } catch (error) {
        console.warn(
          `[${formatTimestamp()}] ⚠️  Server model catalog fetch failed for ${harness}: ${getErrorMessage(error)}`
        );
        return undefined;
      }
    })
  );
  return Object.fromEntries(
    entries.filter((entry): entry is readonly [string, string[]] => entry !== undefined)
  );
}

/**
 * Overlay the server catalog onto locally discovered models: for catalog-backed
 * harnesses the server list (which can grow new variants without a CLI release)
 * replaces the local result. Harnesses that discover locally are never
 * overridden, whatever the supplied catalog contains.
 */
// fallow-ignore-next-line unused-export
export function applyCatalogOverlay(
  discovered: Record<string, string[]>,
  catalog: Record<string, string[]>,
  localDiscoveryOnly: ReadonlySet<string>
): Record<string, string[]> {
  for (const [harness, models] of Object.entries(catalog)) {
    if (localDiscoveryOnly.has(harness)) continue;
    discovered[harness] = models;
  }
  return discovered;
}

/** Reported when an installed local-discovery harness returns no models. */
const CODEX_EMPTY_DISCOVERY_MESSAGE =
  'Codex model discovery returned no visible models. Check the local Codex login and daemon logs, then refresh again.';

// ─── Diff helpers ────────────────────────────────────────────────────────────

/** Per-harness diff between two model snapshots. */
interface ModelDiff {
  /** Models present in `next` but not in `previous`, grouped by harness. */
  added: Record<string, string[]>;
  /** Models present in `previous` but not in `next`, grouped by harness. */
  removed: Record<string, string[]>;
  /** True when at least one harness has a non-empty added or removed list. */
  hasChanges: boolean;
}

/** Whether a per-harness model map has at least one harness entry. */
function hasEntries(map: Record<string, string[]>): boolean {
  return Object.keys(map).length > 0;
}

/** Set difference `a \ b` over model id lists, preserving the order of `a`. */
function difference(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] {
  const exclude = new Set(b);
  return (a ?? []).filter((model) => !exclude.has(model));
}

/**
 * For every harness present in `from`, the models absent from the matching
 * harness in `against`, grouped by harness. Harnesses with no difference are
 * omitted, so the result contains only real changes. A harness that appears
 * solely in `from` is therefore reported in full.
 *
 * Comparison is set-based, so model order within a harness is irrelevant.
 */
function perHarnessDifference(
  from: Record<string, string[]>,
  against: Record<string, string[]>
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const harness of Object.keys(from)) {
    const models = difference(from[harness], against[harness]);
    if (models.length > 0) {
      result[harness] = models;
    }
  }
  return result;
}

/**
 * Compute the per-harness diff between the previously pushed model snapshot
 * and the freshly discovered set. A `null` previous snapshot is treated as
 * an empty record (everything is "added"), which forces an initial push.
 */
function diffModels(
  previous: Record<string, string[]> | null,
  next: Record<string, string[]>
): ModelDiff {
  const prev = previous ?? {};
  const added = perHarnessDifference(next, prev);
  const removed = perHarnessDifference(prev, next);
  return {
    added,
    removed,
    hasChanges: hasEntries(added) || hasEntries(removed),
  };
}

/**
 * Format a per-harness model map as a human-readable list for log output.
 * Returns e.g. `opencode: model-a, model-b; pi: model-c`.
 */
function formatModelMap(map: Record<string, string[]>): string {
  return Object.entries(map)
    .map(([harness, models]) => `${harness}: ${models.join(', ')}`)
    .join('; ');
}

/**
 * Whether the harness capability fingerprint differs from the last pushed one.
 * A `null` previous fingerprint (never pushed) is treated as "unchanged" so the
 * model diff alone decides the initial push.
 */
function harnessFingerprintChanged(previous: string | null, next: string): boolean {
  return previous !== null && previous !== next;
}

/**
 * Emit the human-readable model-refresh log lines after a successful push:
 * additions first, then removals, then the total-count summary. Called only on
 * success so transient failures do not re-print the same diff each tick.
 */
function logRefreshOutcome(diff: ModelDiff, totalCount: number): void {
  if (hasEntries(diff.added)) {
    console.log(`[${formatTimestamp()}] ➕ New models detected — ${formatModelMap(diff.added)}`);
  }
  if (hasEntries(diff.removed)) {
    console.log(
      `[${formatTimestamp()}] ➖ Models no longer available — ${formatModelMap(diff.removed)}`
    );
  }
  const summary = totalCount > 0 ? `${totalCount} models` : 'none discovered';
  console.log(`[${formatTimestamp()}] 🔄 Model refresh pushed: ${summary}`);
}

type PushModelsSnapshotOutcome =
  | { kind: 'skipped_no_changes' }
  | {
      kind: 'pushed';
      snapshot: {
        lastPushedModels: Record<string, string[]>;
        lastPushedHarnessFingerprint: string;
      };
      /** Post-write-policy counts from the backend; absent against an old backend. */
      modelCounts?: Record<string, number> | undefined;
    }
  | { kind: 'failed'; message: string };

function logPushOutcome(
  modelDiff: ModelDiff,
  totalCount: number,
  options?: { logPrefix?: string | undefined }
): void {
  if (options?.logPrefix) {
    console.log(
      `[${formatTimestamp()}] 🔄 ${options.logPrefix}: ${totalCount > 0 ? `${totalCount} models` : 'none discovered'}`
    );
    return;
  }
  logRefreshOutcome(modelDiff, totalCount);
}

const pushModelsSnapshotMutationEffect = (
  models: Record<string, string[]>,
  modelDiff: ModelDiff,
  nextHarnessFingerprint: string,
  ctxConfig: ModelRefreshConfig,
  options?: { logPrefix?: string | undefined }
): Effect.Effect<
  Extract<PushModelsSnapshotOutcome, { kind: 'pushed' }>,
  unknown,
  ModelRefreshEnv
> =>
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;

    const result = yield* Effect.tryPromise({
      try: async () =>
        env.machine.refreshCapabilities({
          availableHarnesses: ctxConfig.availableHarnesses,
          harnessVersions: ctxConfig.harnessVersions,
          availableModels: models,
        }),
      catch: (e) => e,
    });

    const totalCount = Object.values(models).flat().length;
    logPushOutcome(modelDiff, totalCount, options);

    return {
      kind: 'pushed',
      snapshot: {
        lastPushedModels: models,
        lastPushedHarnessFingerprint: nextHarnessFingerprint,
      },
      modelCounts: result?.modelCounts,
    };
  });

/** Push a model snapshot when it differs from the last pushed state. */
const pushModelsSnapshotIfChangedEffect = (
  models: Record<string, string[]>,
  options?: { logPrefix?: string | undefined }
): Effect.Effect<PushModelsSnapshotOutcome, never, ModelRefreshEnv> =>
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;
    const { state } = env;

    if (!env.config) {
      return { kind: 'skipped_no_changes' } satisfies PushModelsSnapshotOutcome;
    }

    const lastPushedModels = yield* Ref.get(state.lastPushedModels);
    const lastPushedHarnessFingerprint = yield* Ref.get(state.lastPushedHarnessFingerprint);
    const modelDiff = diffModels(lastPushedModels, models);
    const nextHarnessFingerprint = harnessCapabilitiesFingerprint(
      env.config.availableHarnesses,
      env.config.harnessVersions
    );

    if (
      !modelDiff.hasChanges &&
      !harnessFingerprintChanged(lastPushedHarnessFingerprint, nextHarnessFingerprint)
    ) {
      return { kind: 'skipped_no_changes' } satisfies PushModelsSnapshotOutcome;
    }

    const outcome = yield* pushModelsSnapshotMutationEffect(
      models,
      modelDiff,
      nextHarnessFingerprint,
      env.config,
      options
    );
    return outcome;
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        const message = getErrorMessage(error);
        console.warn(`[${formatTimestamp()}] ⚠️  Model refresh failed: ${message}`);
        return { kind: 'failed', message } satisfies PushModelsSnapshotOutcome;
      })
    )
  );

/**
 * Read the last pushed snapshot, build the next one, push it when it changed
 * and record it — as one step under `modelsPushLock`. The backend replaces the
 * whole availableModels map on every push, so without the lock two concurrent
 * callers would build from the same snapshot and the later push would drop the
 * earlier caller's harness update.
 */
const commitModelsSnapshotEffect = (
  buildNext: (current: Record<string, string[]> | null) => Record<string, string[]>,
  options?: { logPrefix?: string | undefined }
): Effect.Effect<PushModelsSnapshotOutcome, never, ModelRefreshEnv> =>
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;
    const { state } = env;
    return yield* state.modelsPushLock.withPermits(1)(
      Effect.gen(function* () {
        const next = buildNext(yield* Ref.get(state.lastPushedModels));
        const outcome = yield* pushModelsSnapshotIfChangedEffect(next, options);
        if (outcome.kind === 'pushed') {
          yield* Ref.set(state.lastPushedModels, outcome.snapshot.lastPushedModels);
          yield* Ref.set(
            state.lastPushedHarnessFingerprint,
            outcome.snapshot.lastPushedHarnessFingerprint
          );
        }
        return outcome;
      })
    );
  });

/**
 * Run one complete discovery cycle with the shared refresh-cycle lock held, so
 * a slower, older cycle can never publish over a newer one. Harnesses still
 * discover concurrently inside a cycle; `modelsPushLock` is taken inside this
 * one by `commitModelsSnapshotEffect` (lock order: cycle lock → push lock).
 */
const withModelsRefreshCycleLock = <A, E>(
  effect: Effect.Effect<A, E, ModelRefreshEnv>
): Effect.Effect<A, E, ModelRefreshEnv> =>
  Effect.gen(function* () {
    const { state } = yield* ModelRefreshEnv;
    return yield* state.modelsRefreshLock.withPermits(1)(effect);
  });

/** One manual refresh cycle: catalog fetch → discovery → policy → commit. */
const refreshModelsCycleEffect = (
  ctxConfig: ModelRefreshConfig
): Effect.Effect<RefreshModelsOutcome, never, ModelRefreshEnv> =>
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;

    const outcome = yield* Effect.gen(function* () {
      const gateway = env.gateway;
      if (gateway) {
        yield* Effect.tryPromise({
          try: () => gateway.refreshModelCatalog(),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              console.warn(
                `[${formatTimestamp()}] ⚠️  AI Gateway model catalog refresh failed: ${getErrorMessage(error)}`
              );
            })
          )
        );
      }

      const catalog = yield* Effect.promise(() => fetchHarnessCatalog(env.catalog));
      const models = yield* Effect.tryPromise({
        try: async () => discoverModels(env.agentServices),
        catch: (e) => e,
      });

      // Installed (present in the map) with no models means the read failed. Fail
      // the whole refresh before anything is registered or pushed, so the prior
      // committed snapshot survives; the existing catch below reports this.
      const emptyLocalDiscovery = Object.entries(models).some(
        ([harness, list]) => env.localDiscoveryOnlyHarnesses.has(harness) && list.length === 0
      );
      if (emptyLocalDiscovery) {
        return yield* Effect.fail(new Error(CODEX_EMPTY_DISCOVERY_MESSAGE));
      }

      applyCatalogOverlay(models, catalog, env.localDiscoveryOnlyHarnesses);

      const freshConfig = yield* Effect.tryPromise({
        try: async () => env.machine.ensureMachineRegistered(),
        catch: (e) => e,
      });
      ctxConfig.availableHarnesses = freshConfig.availableHarnesses;
      ctxConfig.harnessVersions = freshConfig.harnessVersions;

      return yield* commitModelsSnapshotEffect(() => models);
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          const message = getErrorMessage(error);
          console.warn(`[${formatTimestamp()}] ⚠️  Model refresh failed: ${message}`);
          return { kind: 'failed', message } satisfies RefreshModelsOutcome;
        })
      )
    );

    if (outcome.kind === 'pushed') {
      return {
        kind: 'pushed',
        snapshot: outcome.snapshot,
        modelCounts: outcome.modelCounts,
      } satisfies RefreshModelsOutcome;
    }

    if (outcome.kind === 'skipped_no_changes') {
      return { kind: 'skipped_no_changes' } satisfies RefreshModelsOutcome;
    }

    return outcome satisfies RefreshModelsOutcome;
  });

/** Re-discover models and push capability updates when the set has changed. */
export const refreshModelsEffect: Effect.Effect<RefreshModelsOutcome, never, ModelRefreshEnv> =
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;

    // No config: nothing to discover, and no reason to hold the cycle lock.
    if (!env.config) {
      return { kind: 'noop' } satisfies RefreshModelsOutcome;
    }

    return yield* withModelsRefreshCycleLock(refreshModelsCycleEffect(env.config));
  });

/**
 * Merge one harness's discovery result into the previous snapshot, applying
 * the server catalog overlay for catalog-backed harnesses.
 */
// fallow-ignore-next-line complexity
function nextSnapshotAfterHarness(
  current: Record<string, string[]> | null,
  harness: string,
  result: { installed: boolean; models: string[] },
  catalog: Record<string, string[]>,
  localDiscoveryOnly: ReadonlySet<string>
): Record<string, string[]> {
  const next = { ...(current ?? {}) };
  if (!result.installed) {
    delete next[harness];
    return next;
  }
  next[harness] = localDiscoveryOnly.has(harness)
    ? result.models
    : (catalog[harness] ?? result.models);
  return next;
}

const discoverAndPushHarnessModelsEffect = (
  harness: string,
  service: HarnessModelSource,
  catalog: Record<string, string[]>
): Effect.Effect<void, never, ModelRefreshEnv> =>
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;
    // Discovery runs outside the push lock — but inside the cycle lock — so harnesses still discover concurrently.
    const result = yield* Effect.promise(() => discoverModelsForHarness(harness, service));

    // An installed local-discovery harness that reports no models is a failed
    // read (expired login, unsupported command), not an authoritative empty
    // list: keep the previously reported entry and let other harnesses commit.
    if (
      result.installed &&
      result.models.length === 0 &&
      env.localDiscoveryOnlyHarnesses.has(harness)
    ) {
      console.warn(
        `[${formatTimestamp()}] ⚠️  ${harness} model discovery returned no visible models — keeping the previous model list`
      );
      return;
    }

    yield* commitModelsSnapshotEffect(
      (current) =>
        nextSnapshotAfterHarness(
          current,
          harness,
          result,
          catalog,
          env.localDiscoveryOnlyHarnesses
        ),
      { logPrefix: `${harness} models updated` }
    );
  });

/**
 * One background cycle: catalog fetch → concurrent per-harness discovery and
 * commits — all while the shared refresh-cycle lock is held.
 */
const backgroundDiscoveryCycleEffect: Effect.Effect<void, never, ModelRefreshEnv> = Effect.gen(
  function* () {
    const env = yield* ModelRefreshEnv;

    const catalog = yield* Effect.promise(() => fetchHarnessCatalog(env.catalog));

    yield* Effect.forEach(
      Array.from(env.agentServices.entries()),
      ([harness, service]) => discoverAndPushHarnessModelsEffect(harness, service, catalog),
      { concurrency: 'unbounded' }
    );
  }
);

/**
 * Discover models for each harness in parallel and push updates independently
 * as each harness completes. Preserves cached models for harnesses that have not
 * finished discovery yet.
 */
export const startBackgroundModelDiscoveryEffect: Effect.Effect<void, never, ModelRefreshEnv> =
  Effect.gen(function* () {
    const env = yield* ModelRefreshEnv;

    if (!env.config) return;

    yield* withModelsRefreshCycleLock(backgroundDiscoveryCycleEffect);
  });
