/**
 * Static local command: print a document template. No auth, no chatroom.
 *
 * The PRD skeleton is built from the backend's template spec, so a change to the
 * section names, order or policy tokens lands here with no second edit; the
 * printed skeleton is asserted to pass `parsePrd` in the unit test.
 */

import {
  describeDocumentAuthors,
  DOCUMENT_REVISION_VERB,
  type DocumentKind,
} from '@workspace/backend/src/domain/entities/document.js';
import {
  PRD_NONE_TOKEN,
  PRD_NO_UI_TOKEN,
  PRD_REQUIREMENT_HEADING_PREFIX,
  PRD_REQUIREMENT_SEPARATOR,
  PRD_SECTION_NAMES,
  PRD_SECTION_ORDER,
  type PrdSectionName,
} from '@workspace/backend/src/domain/prd/prd-template-spec.js';

import { printDocumentInputError, publishableKind } from './document-inputs.js';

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

/** Print the template for `kind`. Returns false (after printing) for an unknown kind. */
export function printDocumentViewTemplate(
  kind: string,
  options: { cli?: string | undefined } = {}
): boolean {
  const cli = options.cli ?? 'chatroom';
  const resolved: DocumentKind | null = publishableKind(kind);
  if (resolved === null) {
    printDocumentInputError({ _tag: 'InvalidDocumentKind', kind });
    return false;
  }
  if (resolved === 'prd') {
    console.log(renderPrdTemplate());
    return true;
  }
  printKindHeader(resolved, cli);
  return true;
}

/** The non-PRD template: the kind, who may publish it, and the three command lines. */
function printKindHeader(kind: DocumentKind, cli: string): void {
  console.log(`Document kind: ${kind}`);
  console.log(`Owner roles: ${describeDocumentAuthors(kind)}`);
  console.log(`Publish: ${cli} document publish --kind ${kind} --from-file <path|->`);
  console.log(
    `Revise: ${cli} document ${DOCUMENT_REVISION_VERB} --document-id <id> --from-file <path|->`
  );
  console.log(`Read: ${cli} document read --document-id <id>`);
}
