/**
 * Guidelines CLI Commands
 *
 * Commands for viewing review guidelines by type.
 * The commands are public. A backend failure prints the bundled reference
 * text with one stderr warning.
 */

import {
  composeGuidelines,
  GUIDELINE_TYPE_DESCRIPTIONS,
  GUIDELINE_TYPES,
} from '@workspace/backend/prompts/review-guidelines/index.js';
import type { Layer } from 'effect';
import { Effect } from 'effect';

import type { GuidelinesDeps } from './deps.js';
import { api } from '../../api.js';
import { createConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';
import { BackendService, BackendServiceLive } from '../../infrastructure/services/index.js';

// ─── Re-exports for testing ────────────────────────────────────────────────

export type { GuidelinesDeps } from './deps.js';
export interface ViewGuidelinesOptions {
  type: string;
}

const VALID_TYPES: readonly string[] = GUIDELINE_TYPES;

// ─── Domain errors ─────────────────────────────────────────────────────────

export type GuidelinesError = { readonly _tag: 'InvalidType'; readonly type: string };

// ─── Default Deps Factory ──────────────────────────────────────────────────

async function createDefaultDeps(): Promise<GuidelinesDeps> {
  const { backend } = await createConvexCommandDeps();
  return { backend };
}

/**
 * Build Effect Layer from GuidelinesDeps (for backward-compat with tests)
 */
function layerFromDeps(deps: GuidelinesDeps): Layer.Layer<BackendService> {
  return BackendServiceLive(deps.backend);
}

// ─── Effect Programs ───────────────────────────────────────────────────────

function printGuidelines(result: { title: string; content: string }): void {
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`📋 ${result.title}`);
  console.log(`${'═'.repeat(60)}\n`);
  console.log(result.content);
  console.log(`\n${'═'.repeat(60)}\n`);
}

/** Print the bundled text and warn once when the backend query fails. */
function useBundledGuidelines(
  reason: Error,
  type: (typeof GUIDELINE_TYPES)[number]
): ReturnType<typeof composeGuidelines> {
  console.error(`⚠️  Using the bundled guidelines: ${reason.message}`);
  return composeGuidelines(type);
}

/**
 * Pure Effect program — no process.exit, no console.error inside except the
 * fallback warning. All caller-visible errors are typed.
 */
// fallow-ignore-next-line unused-export
export const viewGuidelinesEffect = (
  options: ViewGuidelinesOptions
): Effect.Effect<void, GuidelinesError, BackendService> =>
  Effect.gen(function* () {
    const { type } = options;

    // Validate type
    if (!VALID_TYPES.includes(type)) {
      return yield* Effect.fail<GuidelinesError>({ _tag: 'InvalidType', type });
    }

    const guidelineType = type as (typeof GUIDELINE_TYPES)[number];

    // Query backend, then fall back to the bundled composition on failure.
    const backend = yield* BackendService;
    const result = yield* backend
      .query<ReturnType<typeof composeGuidelines>>(api.guidelines.getGuidelines, {
        type: guidelineType,
      })
      .pipe(Effect.catch((cause) => Effect.sync(() => useBundledGuidelines(cause, guidelineType))));

    // Print output (side effect in the Effect monad)
    yield* Effect.sync(() => printGuidelines(result));
  });

/**
 * Pure Effect program for listing guideline types.
 */
// fallow-ignore-next-line unused-export
export const listGuidelineTypesEffect = (): Effect.Effect<void, never, BackendService> =>
  Effect.gen(function* () {
    const backend = yield* BackendService;
    const types = yield* backend
      .query<readonly { type: string; description: string }[]>(
        api.guidelines.listGuidelineTypes,
        {}
      )
      .pipe(
        Effect.catch((cause) =>
          Effect.sync(() => {
            console.error(`⚠️  Using the bundled guideline types: ${cause.message}`);
            return GUIDELINE_TYPE_DESCRIPTIONS;
          })
        )
      );

    // Print output (side effect in the Effect monad)
    yield* Effect.sync(() => {
      console.log(`\n📋 Available Guideline Types\n`);
      console.log(`${'─'.repeat(50)}`);

      for (const t of types) {
        console.log(`  ${t.type.padEnd(12)} - ${t.description}`);
      }

      console.log(`${'─'.repeat(50)}`);
      console.log(`\nUsage: chatroom guidelines view --type=<type>\n`);
    });
  });

// ─── Error Handlers ────────────────────────────────────────────────────────

/**
 * Maps typed errors to console.error + process.exit(1) effects for viewGuidelines.
 * This is the ONLY place process.exit is called in the Effect pipeline.
 */
function handleViewGuidelinesError(err: GuidelinesError): Effect.Effect<void> {
  return Effect.sync(() => {
    console.error(`❌ Invalid guideline type: "${err.type}"`);
    console.error(`   Valid types: ${VALID_TYPES.join(', ')}`);
    process.exit(1);
  });
}

// ─── Entry Points (public API — unchanged signature) ──────────────────────

/**
 * View guidelines by type
 * Runs the Effect and converts typed errors to process.exit + console.error.
 */
export async function viewGuidelines(
  options: ViewGuidelinesOptions,
  deps?: GuidelinesDeps
): Promise<void> {
  const d = deps ?? (await createDefaultDeps());
  const layer = layerFromDeps(d);

  await Effect.runPromise(
    viewGuidelinesEffect(options).pipe(
      Effect.catch((err) => handleViewGuidelinesError(err)),
      Effect.provide(layer)
    )
  );
}

/**
 * List available guideline types
 * Runs the Effect and converts typed errors to process.exit + console.error.
 */
export async function listGuidelineTypes(deps?: GuidelinesDeps): Promise<void> {
  const d = deps ?? (await createDefaultDeps());
  const layer = layerFromDeps(d);

  await Effect.runPromise(listGuidelineTypesEffect().pipe(Effect.provide(layer)));
}
