/** Guideline queries for fetching review guidelines (coding, security, design, performance) by type. */

import { v } from 'convex/values';

import { query } from './_generated/server';
import {
  composeGuidelines,
  GUIDELINE_TYPE_DESCRIPTIONS,
  GUIDELINE_TYPES,
  type GuidelineType,
} from '../prompts/review-guidelines';
import { toLiteralValidators } from '../src/domain/entities/_shared/v-literals-of';

/**
 * Available guideline types
 */
export { GUIDELINE_TYPES, type GuidelineType };

/** Enum-like object: GuidelineTypeEnum.coding === 'coding', etc. */
export const GuidelineTypeEnum = Object.fromEntries(GUIDELINE_TYPES.map((g) => [g, g])) as {
  readonly [K in GuidelineType]: K;
};

/** Convex validator for guideline types. */
export const guidelineTypeValidator = v.union(...toLiteralValidators(GUIDELINE_TYPES));

/** Runtime type guard. */
export const isGuidelineType = (value: unknown): value is GuidelineType =>
  (GUIDELINE_TYPES as readonly string[]).includes(value as string);

/** Returns review guidelines content for the specified type (coding, security, design, performance, or all). */
export const getGuidelines = query({
  args: {
    type: guidelineTypeValidator,
  },
  handler: async (_ctx, args) => {
    return composeGuidelines(args.type);
  },
});

/**
 * List available guideline types
 */
export const listGuidelineTypes = query({
  args: {},
  handler: async () => {
    return GUIDELINE_TYPE_DESCRIPTIONS;
  },
});
