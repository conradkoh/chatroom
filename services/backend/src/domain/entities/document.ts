/**
 * Document entity — the canonical kind vocabulary and author matrix for chatroom documents.
 *
 * A document is a `chatroom_artifacts` row with a typed `kind` (a PRD, a design,
 * research, a review, a note, or a coding standards audit). `plan` and `grounding` remain message types and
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
export const DOCUMENT_KINDS = [
  'prd',
  'design',
  'ux-design',
  'research',
  'review',
  'note',
  'coding-standards-audit',
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** Argument/schema validator derived from DOCUMENT_KINDS, with literal types preserved. */
export const documentKindValidator = v.union(...toLiteralValidators(DOCUMENT_KINDS));

/** Kinds a reader may resolve by id. `plan` and `grounding` are message types, not artifacts. */
export const DOCUMENT_READ_KINDS = [...DOCUMENT_KINDS, 'plan', 'grounding'] as const;
export type DocumentReadKind = (typeof DOCUMENT_READ_KINDS)[number];

/** `*` = any agent role in the active team. */
const ANY_AGENT_ROLE = '*' as const;

/** Who may publish each kind; the backend guards and the `document` CLI pre-check both read it. */
export const DOCUMENT_AUTHORS: Record<DocumentKind, readonly string[]> = {
  prd: ['product-manager'],
  design: ['architect', 'prompt-engineer'],
  'ux-design': ['uiux-engineer'],
  research: ['researcher', 'triage'],
  review: ['reviewer', 'verifier'],
  note: [ANY_AGENT_ROLE],
  'coding-standards-audit': [
    'architect',
    'prompt-engineer',
    'planner',
    'prime',
    'specifier',
    'builder',
    'refine',
    'solo',
  ],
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
export const DOCUMENT_REVISION_VERB = 'revise' as const;

/** Normalize a caller-supplied role key. Case and surrounding spaces do not matter. */
export function normalizeRole(role: string): string {
  return role.trim().toLowerCase();
}

/** The `<documentId>@<version>` citation token (decision 5 of memory/architecture/document-artifacts.md). */
export function formatDocumentCitation(documentId: string, version: number): string {
  return `${documentId}@${version}`;
}

/**
 * The filename's basename without its last extension; `null` when no usable stem is left.
 *
 * One implementation for both sides of the wire: the writer's label fallback
 * (`document-event.ts`) and the webapp's legacy-row surface fallback.
 */
export function documentFilenameStem(filename?: string | undefined): string | null {
  const base = filename?.split('/').pop()?.trim() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = (dot >= 0 ? base.slice(0, dot) : base).replace(/\s+/g, ' ').trim();
  return stem.length > 0 ? stem : null;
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
export function defaultDocumentKindForRole(role: string): DocumentKind {
  return DOCUMENT_KIND_FROM_ROLE[normalizeRole(role)] ?? 'note';
}

/** Who may publish `kind`, phrased for an error message. */
export function describeDocumentAuthors(kind: DocumentKind): string {
  const authors = DOCUMENT_AUTHORS[kind];
  return authors.includes(ANY_AGENT_ROLE) ? 'any agent role' : authors.join(', ');
}
