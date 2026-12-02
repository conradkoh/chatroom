/**
 * Model Refresh — re-discovers harness models and pushes capability updates to
 * the backend when the set has changed.
 */

import type { BreakoutCapabilityReport } from '@workspace/backend/src/domain/entities/breakout-room.js';
import type { CatalogBackedHarness } from '@workspace/backend/src/domain/entities/harness/model-catalog.js';
import type { ConvexHttpClient } from 'convex/browser';
import type { FunctionReference } from 'convex/server';
import { Effect, Ref } from 'effect';

import { prefixCatalogModels } from '@workspace/backend/src/domain/entities/harness/model-provider.js';

import { getDaemonDockerCli, reconcileManagedBreakoutContainers } from './breakout-runtime.js';
import { harnessCapabilitiesFingerprint } from './capabilities-snapshot.js';
import { DaemonMutableStateService, DaemonSessionService } from './daemon-services.js';
import { formatTimestamp } from './daemon-utils.js';
import { discoverModels, discoverModelsForHarness } from './init-daemon.js';
import { api } from '../../api.js';
import { ensureMachineRegistered } from '../../infrastructure/machine/index.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';
import { getErrorMessage } from '../../utils/convex-error.js';
import { buildBreakoutCapabilityReport } from '../infrastructure/local/breakout/breakout-capability-report.js';
import type { RemoteAgentService } from '../infrastructure/local/harness/services/remote-agent-service.js';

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
    }
  | { kind: 'failed'; message: string };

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

// ─── Server model catalog ────────────────────────────────────────────────────

/**
 * Catalog-backed harnesses and their `api.harnesses.<harness>.listModels`
 * endpoints. Claude uses the server catalog directly. Codex prefers its live
 * models.dev discovery and falls back to the server catalog when unavailable.
 *
 * Resolved lazily: `api` may be partially mocked in tests, and accessing a
 * missing module at import time would crash the daemon entry module.
 */
/** A `listModels` catalog endpoint as invoked by the daemon (plain-string session id). */
type CatalogListModelsQuery = FunctionReference<'query', 'public', { sessionId: string }, string[]>;

const MODELS_DEV_MODELS_URL = 'https://models.dev/models.json?type=all';
const MODELS_DEV_CACHE_TTL_MS = 60 * 60 * 1000;
const MODELS_DEV_MODEL_ID_PREFIX = 'openai/';

interface ModelsDevModel {
  id?: unknown;
  type?: unknown;
  reasoning?: unknown;
  tool_call?: unknown;
}

let modelsDevCache:
  | { expiresAt: number; etag?: string; models: string[] }
  | undefined;
let modelsDevRequest: Promise<string[] | undefined> | undefined;

/**
 * Select OpenAI reasoning models that advertise tool calling, then translate
 * the models.dev canonical IDs into Codex model IDs. This catalog is a
 * candidate list: Codex access can still depend on the user's account.
 */
export function parseModelsDevCodexCatalog(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];

  const models: string[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const model = value as ModelsDevModel;
    const id = typeof model.id === 'string' ? model.id : key;
    if (
      !id.startsWith(MODELS_DEV_MODEL_ID_PREFIX) ||
      (model.type !== undefined && model.type !== 'language') ||
      model.reasoning !== true ||
      model.tool_call !== true
    ) {
      continue;
    }

    const openAiModelId = id.slice(MODELS_DEV_MODEL_ID_PREFIX.length);
    if (
      !/^gpt-[a-z0-9.-]+$/i.test(openAiModelId) ||
      openAiModelId.includes('healthcare') ||
      openAiModelId.endsWith('-pro')
    ) {
      continue;
    }
    models.push(openAiModelId);
  }

  const uniqueIds = [...new Set(models)].sort((a, b) => a.localeCompare(b));
  return prefixCatalogModels('openai', uniqueIds);
}

/** Fetch and briefly cache models.dev's OpenAI catalog. Returns undefined on failure. */
async function fetchModelsDevCodexCatalog(): Promise<string[] | undefined> {
  const now = Date.now();
  if (modelsDevCache && modelsDevCache.expiresAt > now) return modelsDevCache.models;
  if (modelsDevRequest) return modelsDevRequest;

  modelsDevRequest = (async () => {
    try {
      const headers = new Headers({ accept: 'application/json' });
      if (modelsDevCache?.etag) headers.set('if-none-match', modelsDevCache.etag);
      const response = await fetch(MODELS_DEV_MODELS_URL, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 304 && modelsDevCache) {
        modelsDevCache.expiresAt = Date.now() + MODELS_DEV_CACHE_TTL_MS;
        return modelsDevCache.models;
      }
      if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
      const catalog: unknown = await response.json();
      const models = parseModelsDevCodexCatalog(catalog);
      if (models.length === 0) throw new Error('models.dev returned no eligible OpenAI models');
      const etag = response.headers.get('etag') ?? undefined;
      modelsDevCache = { expiresAt: Date.now() + MODELS_DEV_CACHE_TTL_MS, etag, models };
      return models;
    } catch (error) {
      console.warn(
        `[${formatTimestamp()}] ⚠️  models.dev model catalog fetch failed: ${getErrorMessage(error)}`
      );
      return modelsDevCache?.models;
    } finally {
      modelsDevRequest = undefined;
    }
  })();
  return modelsDevRequest;
}

/**
 * Catalog-backed harnesses and their `api.harnesses.<harness>.listModels`
 * endpoints. Claude uses the server catalog directly. Codex prefers its live
 * models.dev discovery and falls back to the server catalog when unavailable.
 *
 * Resolved lazily: `api` may be partially mocked in tests, and accessing a
 * missing module at import time would crash the daemon entry module. The
 * generated refs carry convex-helpers' branded session args; the daemon passes
 * plain strings (server validators are `v.string()`), so the refs are narrowed
 * to the daemon's calling convention here.
 */
function getCatalogEndpoints(): Record<
  CatalogBackedHarness,
  { listModels: CatalogListModelsQuery } | undefined
> {
  const harnesses = api.harnesses;
  return {
    'codex-sdk': harnesses?.codexSdk,
    'claude-sdk': harnesses?.claudeSdk,
  } as unknown as Record<CatalogBackedHarness, { listModels: CatalogListModelsQuery } | undefined>;
}

/**
 * Fetch the server model catalog — one query per catalog-backed harness, run
 * concurrently. Codex's server catalog is the fallback for models.dev; a
 * failed query skips that harness so a backend hiccup never blocks discovery.
 */
// fallow-ignore-next-line unused-export
export async function fetchHarnessCatalog(
  client: Pick<ConvexHttpClient, 'query'>,
  sessionId: string
): Promise<Record<string, string[]>> {
  const endpoints = getCatalogEndpoints();
  const entries = await Promise.all(
    (Object.keys(endpoints) as CatalogBackedHarness[]).map(async (harness) => {
      const endpoint = endpoints[harness]?.listModels;
      // Missing endpoint (partially mocked api) — same catch-and-skip as query failures.
      if (!endpoint) return undefined;
      try {
        const serverModels = await client.query(endpoint, { sessionId });
        if (harness === 'codex-sdk') {
          const discoveredModels = await fetchModelsDevCodexCatalog();
          if (discoveredModels) {
            const serverVariantsByBase = new Map<string, string[]>();
            for (const model of serverModels) {
              const variantStart = model.indexOf('[');
              if (variantStart === -1) continue;
              const base = model.slice(0, variantStart);
              serverVariantsByBase.set(base, [...(serverVariantsByBase.get(base) ?? []), model]);
            }
            const catalog = discoveredModels.flatMap((model) => [
              model,
              ...(serverVariantsByBase.get(model) ?? []),
            ]);
            return [harness, catalog] as const;
          }
          return [harness, serverModels] as const;
        }
        return [harness, serverModels] as const;
      } catch (error) {
        console.warn(
          `[${formatTimestamp()}] ⚠️  Server model catalog fetch failed for ${harness}: ${getErrorMessage(error)}`
        );
        return undefined;
      }
    })
  );
  return Object.fromEntries(
    entries.filter((entry): entry is [CatalogBackedHarness, string[]] => entry !== undefined)
  );
}

/**
 * Overlay catalog-backed model lists onto local discovery. Codex uses the live
 * models.dev list when available and keeps server-curated variants for known
 * models; Claude uses its server list directly.
 */
// fallow-ignore-next-line unused-export
export function applyCatalogOverlay(
  discovered: Record<string, string[]>,
  catalog: Record<string, string[]>
): Record<string, string[]> {
  for (const [harness, models] of Object.entries(catalog)) {
    discovered[harness] = models;
  }
  return discovered;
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
 *
 * "Added" = present now but not previously; "removed" = present previously but
 * not now. A harness appearing in only one snapshot is fully attributed to the
 * corresponding side, so a brand-new harness shows up entirely under `added`.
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
  ctxConfig: MachineConfig,
  breakout: BreakoutCapabilityReport,
  options?: { logPrefix?: string | undefined }
): Effect.Effect<
  Extract<PushModelsSnapshotOutcome, { kind: 'pushed' }>,
  unknown,
  DaemonSessionService
> =>
  Effect.gen(function* () {
    const session = yield* DaemonSessionService;

    yield* Effect.tryPromise({
      try: async () =>
        session.backend.mutation(api.machines.refreshCapabilities, {
          sessionId: session.sessionId,
          machineId: session.machineId,
          availableHarnesses: ctxConfig.availableHarnesses,
          harnessVersions: ctxConfig.harnessVersions,
          availableModels: models,
          breakout,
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
    };
  });

/** Push a model snapshot when it differs from the last pushed state. */
const pushModelsSnapshotIfChangedEffect = (
  models: Record<string, string[]>,
  options?: { logPrefix?: string | undefined }
): Effect.Effect<
  PushModelsSnapshotOutcome,
  never,
  DaemonSessionService | DaemonMutableStateService
> =>
  Effect.gen(function* () {
    const session = yield* DaemonSessionService;
    const mutable = yield* DaemonMutableStateService;

    if (!session.config) {
      return { kind: 'skipped_no_changes' } satisfies PushModelsSnapshotOutcome;
    }

    const lastPushedModels = yield* Ref.get(mutable.lastPushedModels);
    const lastPushedHarnessFingerprint = yield* Ref.get(mutable.lastPushedHarnessFingerprint);
    const modelDiff = diffModels(lastPushedModels, models);
    // Built before the fingerprint: a Docker or credential change must force a push.
    const breakout = yield* Effect.promise(() =>
      buildBreakoutCapabilityReport({ docker: getDaemonDockerCli(), convexUrl: session.convexUrl })
    );
    const nextHarnessFingerprint = harnessCapabilitiesFingerprint(
      session.config.availableHarnesses,
      session.config.harnessVersions as Record<string, unknown>,
      breakout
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
      session.config,
      breakout,
      options
    );
    if (outcome.kind === 'pushed') {
      // Settles containers whose room ended while this machine was unreachable. Never throws.
      // It does not kill live execs: a refresh can land mid-turn.
      yield* Effect.promise(() =>
        reconcileManagedBreakoutContainers(session, { clearStrayExecs: false })
      );
    }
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
): Effect.Effect<
  PushModelsSnapshotOutcome,
  never,
  DaemonSessionService | DaemonMutableStateService
> =>
  Effect.gen(function* () {
    const mutable = yield* DaemonMutableStateService;
    return yield* mutable.modelsPushLock.withPermits(1)(
      Effect.gen(function* () {
        const next = buildNext(yield* Ref.get(mutable.lastPushedModels));
        const outcome = yield* pushModelsSnapshotIfChangedEffect(next, options);
        if (outcome.kind === 'pushed') {
          yield* Ref.set(mutable.lastPushedModels, outcome.snapshot.lastPushedModels);
          yield* Ref.set(
            mutable.lastPushedHarnessFingerprint,
            outcome.snapshot.lastPushedHarnessFingerprint
          );
        }
        return outcome;
      })
    );
  });

/** Re-discover models and push capability updates when the set has changed. */
export const refreshModelsEffect: Effect.Effect<
  RefreshModelsOutcome,
  never,
  DaemonSessionService | DaemonMutableStateService
> = Effect.gen(function* () {
  const session = yield* DaemonSessionService;

  if (!session.config) {
    return { kind: 'noop' } satisfies RefreshModelsOutcome;
  }
  const ctxConfig = session.config;

  const outcome = yield* Effect.gen(function* () {
    const catalog = yield* Effect.promise(() =>
      fetchHarnessCatalog(session.client, session.sessionId)
    );
    const models = yield* Effect.tryPromise({
      try: async () => discoverModels(session.agentServices),
      catch: (e) => e,
    });
    applyCatalogOverlay(models, catalog);

    const freshConfig = yield* Effect.tryPromise({
      try: async () => ensureMachineRegistered(),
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
    } satisfies RefreshModelsOutcome;
  }

  if (outcome.kind === 'skipped_no_changes') {
    return { kind: 'skipped_no_changes' } satisfies RefreshModelsOutcome;
  }

  return outcome satisfies RefreshModelsOutcome;
});

/**
 * Merge one harness's discovery result into the previous snapshot, applying
 * the server catalog overlay for catalog-backed harnesses.
 */
function nextSnapshotAfterHarness(
  current: Record<string, string[]> | null,
  harness: string,
  result: { installed: boolean; models: string[] },
  catalog: Record<string, string[]>
): Record<string, string[]> {
  const next = { ...(current ?? {}) };
  if (result.installed) {
    next[harness] = catalog[harness] ?? result.models;
  } else {
    delete next[harness];
  }
  return next;
}

const discoverAndPushHarnessModelsEffect = (
  harness: string,
  service: RemoteAgentService,
  catalog: Record<string, string[]>
): Effect.Effect<void, never, DaemonSessionService | DaemonMutableStateService> =>
  Effect.gen(function* () {
    // Discovery runs outside the lock so harnesses still discover concurrently.
    const result = yield* Effect.promise(() => discoverModelsForHarness(harness, service));
    yield* commitModelsSnapshotEffect(
      (current) => nextSnapshotAfterHarness(current, harness, result, catalog),
      { logPrefix: `${harness} models updated` }
    );
  });

/**
 * Discover models for each harness in parallel and push updates independently
 * as each harness completes. Preserves cached models for harnesses that have not
 * finished discovery yet.
 */
export const startBackgroundModelDiscoveryEffect: Effect.Effect<
  void,
  never,
  DaemonSessionService | DaemonMutableStateService
> = Effect.gen(function* () {
  const session = yield* DaemonSessionService;

  if (!session.config) return;

  const catalog = yield* Effect.promise(() =>
    fetchHarnessCatalog(session.client, session.sessionId)
  );

  yield* Effect.forEach(
    Array.from(session.agentServices.entries()),
    ([harness, service]) => discoverAndPushHarnessModelsEffect(harness, service, catalog),
    { concurrency: 'unbounded' }
  );
});
