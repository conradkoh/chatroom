/**
 * Codex SDK harness — model variant vocabulary (HARNESS-SPECIFIC entity).
 *
 * The general encode/decode grammar lives in `model-variant.ts`; this module
 * owns everything codex-specific: the reasoning-level values, and the exact
 * set of allowed variant combinations. Nothing here generalizes to other
 * harnesses — e.g. Anthropic's thinking/effort are separate settings and live
 * in their own future entity.
 */

import type { ModelVariantSchema } from './model-variant';

/** Allowed reasoning-level values. "none" means "leave the harness default". */
export const CODEX_REASONING_LEVEL_VALUES = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const;

export type CodexReasoningLevel = (typeof CODEX_REASONING_LEVEL_VALUES)[number];

/**
 * The exact set of codex variant param combinations the daemon will accept:
 * no params (plain model id — harness default) or a single `reasoning` level.
 * Any other key or value combination is rejected at spawn.
 *
 * Derived from `CODEX_REASONING_LEVEL_VALUES` so the grammar has one source.
 * These are the levels the Codex SDK accepts, plus the `none` sentinel; which
 * of them a *given model* supports comes from the machine's own Codex catalog
 * at discovery time (see the daemon's `codex-sdk-model-catalog.ts`).
 */
export const CODEX_MODEL_VARIANT_COMBINATIONS = [
  {},
  ...CODEX_REASONING_LEVEL_VALUES.map((reasoning) => ({ reasoning })),
] as const satisfies ModelVariantSchema;
