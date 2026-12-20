/**
 * DeepSeek SDK harness — model variant vocabulary (HARNESS-SPECIFIC entity).
 *
 * The `[thinking=<level>]` suffix is a daemon-side convention. The daemon decodes it
 * into `initialize.reasoningEffort`; the DeepSeek Harness accepts no variant suffix
 * inside a model id. These levels match the DeepSeek adapter's reasoning efforts.
 */

import type { ModelVariantSchema } from './model-variant';

/** Allowed thinking-level values, matching the DeepSeek reasoning-effort vocabulary. */
export const DEEPSEEK_THINKING_LEVEL_VALUES = ['off', 'low', 'high', 'max'] as const;

// fallow-ignore-next-line unused-type
export type DeepseekThinkingLevel = (typeof DEEPSEEK_THINKING_LEVEL_VALUES)[number];

/**
 * The exact set of DeepSeek variant param combinations the daemon accepts:
 * no params (harness default) or a single `thinking` level.
 */
export const DEEPSEEK_MODEL_VARIANT_COMBINATIONS = [
  {},
  ...DEEPSEEK_THINKING_LEVEL_VALUES.map((thinking) => ({ thinking })),
] as const satisfies ModelVariantSchema;
