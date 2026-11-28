// fallow-ignore-file code-duplication
import {
  decodeModelVariant,
  encodeModelVariant,
} from '@workspace/backend/src/domain/entities/harness/model-variant.js';

/** Levels that apply whenever the model does not map them to `null`. */
const BASE_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high'] as const;

/** Levels the SDK honours only when the model maps them to a value. */
const EXPLICIT_ONLY_THINKING_LEVELS = ['xhigh', 'max'] as const;

/** Pi thinking levels, in ascending effort order. Mirrors the SDK's level list. */
// fallow-ignore-next-line unused-export
export const PI_THINKING_LEVELS = [
  ...BASE_THINKING_LEVELS,
  ...EXPLICIT_ONLY_THINKING_LEVELS,
] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

/**
 * Minimal pi model shape needed to derive selectable thinking levels.
 *
 * Structurally satisfied by `Model` from `@earendil-works/pi-coding-agent`
 * (`reasoning` + `thinkingLevelMap`), without importing the SDK's types into
 * code paths that must not load it.
 */
export interface PiThinkingModelShape {
  readonly reasoning?: boolean | undefined;
  readonly thinkingLevelMap?:
    Partial<Record<PiThinkingLevel, string | null | undefined>> | undefined;
}

// fallow-ignore-next-line complexity
export function parsePiSpawnModel(model: string): {
  model: string;
  thinking?: string | undefined;
} {
  if (!model.includes('[')) return { model };

  const decoded = decodeModelVariant(model);
  const thinking = decoded.params.thinking;
  let resolvedModel = decoded.model;

  if (!resolvedModel.includes('/')) {
    const slashIdx = model.indexOf('/');
    const bracketIdx = model.indexOf('[');
    if (slashIdx !== -1 && slashIdx < bracketIdx) {
      resolvedModel = `${model.slice(0, slashIdx)}/${resolvedModel}`;
    }
  }

  return { model: resolvedModel, ...(thinking ? { thinking } : {}) };
}

export function resolvePiThinkingLevel(thinking?: string): PiThinkingLevel | undefined {
  if (!thinking) return undefined;
  if ((PI_THINKING_LEVELS as readonly string[]).includes(thinking)) {
    return thinking as PiThinkingLevel;
  }
  return undefined;
}

/**
 * Thinking levels the SDK will accept for a model.
 *
 * Mirrors `getSupportedThinkingLevels` from `@earendil-works/pi-ai`: non-reasoning
 * models support only `off`; reasoning models drop any level mapped to `null`,
 * and `xhigh`/`max` count only when explicitly mapped (a missing key is not a
 * supported level for those two).
 */
// fallow-ignore-next-line unused-export
export function getSupportedPiThinkingLevels(model: PiThinkingModelShape): PiThinkingLevel[] {
  if (!model.reasoning) return ['off'];

  const levelMap = model.thinkingLevelMap ?? {};
  return [
    ...BASE_THINKING_LEVELS.filter((level) => levelMap[level] !== null),
    ...EXPLICIT_ONLY_THINKING_LEVELS.filter(
      (level) => levelMap[level] !== null && levelMap[level] !== undefined
    ),
  ];
}

/**
 * Expand one pi model into its selectable catalog ids: the plain base id first
 * (preserves the default selection), then one `[thinking=<level>]` id per level
 * the model supports.
 *
 * A model whose only supported level is `off` emits only the base id — a
 * redundant `[thinking=off]` row would just duplicate it.
 */
export function expandPiModelVariantIds(baseId: string, model: PiThinkingModelShape): string[] {
  const levels = getSupportedPiThinkingLevels(model);
  if (levels.length === 1 && levels[0] === 'off') return [baseId];

  return [baseId, ...levels.map((level) => encodeModelVariant(baseId, { thinking: level }))];
}
