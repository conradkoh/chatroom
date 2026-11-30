/**
 * PRD Template Spec
 *
 * The single source of truth for the PRD markdown contract produced by the
 * product-manager: section names and order, the requirement-id format, limits,
 * tokens and the parser error-code union.
 *
 * Every consumer (the parser, `documents.publish`/`documents.revise`, the CLI
 * `document view-template`, future prompts) imports these constants instead of
 * re-declaring string literals, so the template can only change in one place.
 *
 * Constraints:
 * - Pure module: no imports, no side effects, no Convex types.
 * - Section order is fixed; `Open questions for the user` is last.
 * - A PRD's markdown is the only stored truth (`ParsedPrd` is a derived read contract),
 *   so these names must stay stable for already-published PRDs.
 */

/** Maximum PRD length in characters; longer PRDs are rejected at write time. */
export const PRD_MAX_CHARS = 40_000;
/** Token that stands in for an intentionally empty list. */
export const PRD_NONE_TOKEN = 'None observed.';
/** Token that states the product has no UI surface, so no ux-design is needed. */
export const PRD_NO_UI_TOKEN = 'No UI surface: no uiux-engineer design needed.';
/** Requirement id format: R1, R2, … (1-based, no leading zeros). */
export const PRD_REQUIREMENT_ID_PATTERN = /^R([1-9]\d*)$/;
/** Separator between a requirement id and its title in headings. */
export const PRD_REQUIREMENT_SEPARATOR = '—';
/** Markdown heading prefix for a requirement block. */
export const PRD_REQUIREMENT_HEADING_PREFIX = '### ';

export const PRD_SECTION_NAMES = {
  summary: 'Summary',
  problem: 'Problem statement',
  requirements: 'Requirements',
  inScope: 'In scope',
  outOfScope: 'Out of scope',
  consistency: 'Consistency with existing functionality',
  uiux: 'UI and UX review',
  decisions: 'Product decisions made',
  openQuestions: 'Open questions for the user',
} as const;
export type PrdSectionName = keyof typeof PRD_SECTION_NAMES;

/** Canonical order; `Open questions for the user` is last. */
export const PRD_SECTION_ORDER: readonly PrdSectionName[] = [
  'summary',
  'problem',
  'requirements',
  'inScope',
  'outOfScope',
  'consistency',
  'uiux',
  'decisions',
  'openQuestions',
];
/** Every section is required; nothing may be omitted. */
export const PRD_REQUIRED_SECTIONS: readonly PrdSectionName[] = PRD_SECTION_ORDER;
/** Sections where `None observed.` may stand in for an empty list. */
export const PRD_NONE_ALLOWED_SECTIONS: readonly PrdSectionName[] = [
  'outOfScope',
  'decisions',
  'openQuestions',
];

export type PrdParseErrorCode =
  | 'PRD_TITLE_MISSING'
  | 'PRD_SECTION_MISSING'
  | 'PRD_SECTION_ORDER'
  | 'PRD_SECTION_EMPTY'
  | 'PRD_REQUIREMENT_LIST_EMPTY'
  | 'PRD_REQUIREMENT_ID_INVALID'
  | 'PRD_TOO_LONG'
  | 'PRD_FENCE_UNCLOSED';
