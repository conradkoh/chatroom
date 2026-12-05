/**
 * Canonical document templates — the one renderer the CLI and the webapp both read.
 *
 * `prd` and `coding-standards-audit` are fill-in skeletons; the other artifact kinds are guidance (kind,
 * owner roles, publish/revise/read examples) with no prescribed body skeleton;
 * `plan` and `grounding` delegate to their existing full-output generators, so the
 * webapp can never show a shorter template than the CLI prints.
 *
 * Constraints:
 * - Pure module: string functions only, no console, no auth, no DB, no ambient env.
 * - No provenance or "no skeleton" prose here; the webapp owns those sentences.
 */

import { renderCodingStandardsAuditTemplate } from './coding-standards-audit-template';
import {
  describeDocumentAuthors,
  DOCUMENT_REVISION_VERB,
  isDocumentKind,
  type DocumentKind,
  type DocumentReadKind,
} from '../../../src/domain/entities/document';
import {
  PRD_NONE_TOKEN,
  PRD_NO_UI_TOKEN,
  PRD_REQUIREMENT_HEADING_PREFIX,
  PRD_REQUIREMENT_SEPARATOR,
  PRD_SECTION_NAMES,
  PRD_SECTION_ORDER,
  type PrdSectionName,
} from '../../../src/domain/prd/prd-template-spec';
import { viewGroundingTemplate } from '../grounding/view-template';
import { viewPlanTemplate } from '../plan/view-template';

/** A template with a fill-in skeleton, or guidance with no prescribed body. */
export type DocumentTemplateShape = 'skeleton' | 'guidance';

export interface CanonicalDocumentTemplate {
  kind: DocumentReadKind;
  shape: DocumentTemplateShape;
  text: string;
}

export interface DocumentTemplateOptions {
  /** Resolved invocation for the command examples (`chatroom` by default). */
  cli?: string | undefined;
}

/** One placeholder body per PRD section; the policy tokens are the parser's own constants. */
const PRD_PLACEHOLDERS: Readonly<Record<PrdSectionName, string>> = {
  summary: '- <the product outcome, in one paragraph>',
  problem: '- <the problem this solves>',
  requirements: [
    `${PRD_REQUIREMENT_HEADING_PREFIX}R1 ${PRD_REQUIREMENT_SEPARATOR} <requirement title>`,
    '',
    '- <what the requirement asks for, in observable terms>',
  ].join('\n'),
  inScope: '- <what this document covers>',
  outOfScope: `- ${PRD_NONE_TOKEN}`,
  consistency: '- <how this fits the existing product>',
  uiux: `- ${PRD_NO_UI_TOKEN}`,
  decisions: '- <decisions already made>',
  openQuestions: `- ${PRD_NONE_TOKEN}`,
};

/** The PRD skeleton: H1, then every section in template order. */
function renderPrdTemplate(): string {
  const sections = PRD_SECTION_ORDER.map((name) =>
    [`## ${PRD_SECTION_NAMES[name]}`, '', PRD_PLACEHOLDERS[name]].join('\n')
  );
  return ['# PRD: <title>', '', sections.join('\n\n')].join('\n');
}

/** The guidance-only template: the kind, who may publish it, and the three command lines. */
function renderKindGuidance(kind: DocumentKind, cli: string): string {
  return [
    `Document kind: ${kind}`,
    `Owner roles: ${describeDocumentAuthors(kind)}`,
    `Publish: ${cli} document publish --kind ${kind} --from-file <path|->`,
    `Revise: ${cli} document ${DOCUMENT_REVISION_VERB} --document-id <id> --from-file <path|->`,
    `Read: ${cli} document read --document-id <id>`,
  ].join('\n');
}

/** Overload for callers that already validated (the CLI's publishable-kind check). */
export function viewDocumentTemplate(
  kind: DocumentKind,
  options?: DocumentTemplateOptions
): CanonicalDocumentTemplate;
/** Any other string: `null` when this app version has no template for it. */
export function viewDocumentTemplate(
  kind: string,
  options?: DocumentTemplateOptions
): CanonicalDocumentTemplate | null;
// The branch count is intentional: each guard is a distinct kind family in precedence order
// (delegated message types, then the validated artifact kinds, then skeleton vs guidance), so
// reading one function tells you exactly which text a kind gets.
// fallow-ignore-next-line complexity
export function viewDocumentTemplate(
  kind: string,
  options: DocumentTemplateOptions = {}
): CanonicalDocumentTemplate | null {
  const cli = options.cli ?? 'chatroom';
  if (kind === 'coding-standards-audit') {
    return {
      kind: 'coding-standards-audit',
      shape: 'skeleton',
      text: renderCodingStandardsAuditTemplate(),
    };
  }
  if (kind === 'plan') {
    return {
      kind: 'plan',
      shape: 'skeleton',
      text: viewPlanTemplate({ nativeIntegration: true, cli: options.cli }),
    };
  }
  if (kind === 'grounding') {
    return { kind: 'grounding', shape: 'skeleton', text: viewGroundingTemplate() };
  }
  if (!isDocumentKind(kind)) return null;
  if (kind === 'prd') return { kind: 'prd', shape: 'skeleton', text: renderPrdTemplate() };
  return { kind, shape: 'guidance', text: renderKindGuidance(kind, cli) };
}
