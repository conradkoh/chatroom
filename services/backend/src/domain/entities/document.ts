/**
 * Document entity — the canonical kind vocabulary and author matrix for chatroom documents.
 *
 * A document is a `chatroom_artifacts` row with a typed `kind` (a PRD, a design,
 * research, a review, or a note). `plan` and `grounding` remain message types and
 * are only *read* through the same façade, which is why they appear in
 * DOCUMENT_READ_KINDS and not in DOCUMENT_KINDS.
 *
 * DOCUMENT_AUTHORS is the single source of truth for who may publish which kind:
 * the backend publish/revise guards enforce it and the `document` CLI pre-check
 * (package 2) imports it, so the two cannot drift.
 *
 * Constraints:
 * - Pure module: no Convex runtime imports beyond the validator builders, no side effects.
 * - Roles are the canonical lowercase agent-role keys (packages/shared/src/domain/agent-role.ts).
 * - `user` is never an author, not even of a `note`.
 */

import { v } from 'convex/values';

import { toLiteralValidators } from './_shared/v-literals-of';

/** Publishable document kinds (stored in `chatroom_artifacts.kind`). */
export const DOCUMENT_KINDS = ['prd', 'design', 'ux-design', 'research', 'review', 'note'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** Argument/schema validator derived from DOCUMENT_KINDS, with literal types preserved. */
export const documentKindValidator = v.union(...toLiteralValidators(DOCUMENT_KINDS));

/** Kinds a reader may resolve by id. `plan` and `grounding` are message types, not artifacts. */
// The package-2 `document` CLI validates read kinds against this list; asserted in document.spec.ts.
// fallow-ignore-next-line unused-export
export const DOCUMENT_READ_KINDS = [...DOCUMENT_KINDS, 'plan', 'grounding'] as const;
export type DocumentReadKind = (typeof DOCUMENT_READ_KINDS)[number];

/** `*` = any agent role in the active team. */
const ANY_AGENT_ROLE = '*' as const;

/** Who may publish each kind. Author checks lower-case the caller's role first. */
// The package-2 `document` CLI pre-check imports the matrix, so the two cannot drift.
// fallow-ignore-next-line unused-export
export const DOCUMENT_AUTHORS: Record<DocumentKind, readonly string[]> = {
  prd: ['product-manager'],
  design: ['architect', 'prompt-engineer'],
  'ux-design': ['uiux-engineer'],
  research: ['researcher', 'triage'],
  review: ['reviewer', 'verifier'],
  note: [ANY_AGENT_ROLE],
};

/** The kind a role publishes by default; roles with no owned kind publish `note`. */
const DOCUMENT_KIND_FROM_ROLE: Readonly<Record<string, DocumentKind>> = {
  'product-manager': 'prd',
  architect: 'design',
  'prompt-engineer': 'design',
  'uiux-engineer': 'ux-design',
  researcher: 'research',
  triage: 'research',
  reviewer: 'review',
  verifier: 'review',
};

/** The only role that may author a `type: 'plan'` message. */
export const PLAN_AUTHOR_ROLE = 'architect' as const;

/** `revise` is the document revision verb: a new version in the same group (plans use `--supersedes`). */
// The `document` CLI prints this verb; no backend module consumes it in this package.
// fallow-ignore-next-line unused-export
export const DOCUMENT_REVISION_VERB = 'revise' as const;

/** Normalize a caller-supplied role key. */
function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

/** True when `value` is a publishable document kind (so `plan`/`grounding` are rejected). */
export function isDocumentKind(value: string): value is DocumentKind {
  return (DOCUMENT_KINDS as readonly string[]).includes(value);
}

/** True when `role` may publish `kind`. Role keys are case-insensitive; `user` never may. */
export function isDocumentAuthor(kind: DocumentKind, role: string): boolean {
  const normalized = normalizeRole(role);
  if (normalized.length === 0 || normalized === 'user') return false;
  const authors = DOCUMENT_AUTHORS[kind];
  return authors.includes(ANY_AGENT_ROLE) || authors.includes(normalized);
}

/** The kind `role` publishes by default; `note` when the role owns no kind. */
// The package-2 `document` CLI defaults `--kind` from the role; asserted in document.spec.ts.
// fallow-ignore-next-line unused-export
export function defaultDocumentKindForRole(role: string): DocumentKind {
  return DOCUMENT_KIND_FROM_ROLE[normalizeRole(role)] ?? 'note';
}

/** Who may publish `kind`, phrased for an error message. */
export function describeDocumentAuthors(kind: DocumentKind): string {
  const authors = DOCUMENT_AUTHORS[kind];
  return authors.includes(ANY_AGENT_ROLE) ? 'any agent role' : authors.join(', ');
}
