import { describe, expect, it } from 'vitest';

import { parseHandoffDocumentCitations } from './parseHandoffDocumentCitations';

/** Real artifact ids are 32 characters; the parser only accepts ids of 20 or more. */
const DOC_A = 'jx7abc123def456ghi789jkl0';
const DOC_B = 'kq8def456ghi789jkl012mno1';

describe('parseHandoffDocumentCitations', () => {
  it('reads the entry-agent line with a backticked kind and description', () => {
    const content = [
      '## Summary',
      'The design is ready.',
      '',
      '## Document ids',
      `- \`${DOC_A}@2\` — \`ux-design\` — Design for the entry point`,
      '',
      '## Escalation items',
      '- None observed.',
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([
      {
        documentId: DOC_A,
        version: 2,
        kind: 'ux-design',
        description: 'Design for the entry point',
      },
    ]);
  });

  it('reads the coordinator line and keeps the last segment as the label', () => {
    const content = [
      '## Documents',
      `- \`${DOC_A}@1\` — prd — product-manager — what it governs`,
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([
      { documentId: DOC_A, version: 1, kind: 'prd', description: 'what it governs' },
    ]);
  });

  it('accepts the `## Documents` heading as well as `## Document ids`', () => {
    const content = ['## Documents', `- \`${DOC_B}@4\` — design — architect — API surface`].join(
      '\n'
    );

    expect(parseHandoffDocumentCitations(content)).toEqual([
      { documentId: DOC_B, version: 4, kind: 'design', description: 'API surface' },
    ]);
  });

  it('keeps two citations in first-seen order', () => {
    const content = [
      '## Document ids',
      `- \`${DOC_B}@1\` — prd — second in the list`,
      `- \`${DOC_A}@3\` — design — first in the list`,
    ].join('\n');

    expect(parseHandoffDocumentCitations(content).map((citation) => citation.documentId)).toEqual([
      DOC_B,
      DOC_A,
    ]);
  });

  it('deduplicates a repeated citation', () => {
    const content = [
      '## Document ids',
      `- \`${DOC_A}@2\` — prd — once`,
      `- \`${DOC_A}@2\` — prd — twice`,
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([
      { documentId: DOC_A, version: 2, kind: 'prd', description: 'once' },
    ]);
  });

  it('returns [] when the heading is absent, even with a citation in prose', () => {
    expect(parseHandoffDocumentCitations(`Read \`${DOC_A}@1\` before you start.`)).toEqual([]);
  });

  it('ignores a fenced example of the citation list', () => {
    const content = [
      '## Summary',
      'Example shape:',
      '```markdown',
      '## Document ids',
      `- \`${DOC_A}@1\` — prd — an example`,
      '```',
      '',
      '## Escalation items',
      '- None observed.',
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([]);
  });

  it('returns [] for the template `None` placeholder under the heading', () => {
    const content = [
      '## Documents',
      "None — the user's message is the source.",
      '',
      '## Scope',
      '- In scope: the chip row.',
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([]);
  });

  it('stops at the next heading', () => {
    const content = [
      '## Document ids',
      `- \`${DOC_A}@1\` — prd — inside the section`,
      '### Next',
      `- \`${DOC_B}@1\` — prd — after the section`,
    ].join('\n');

    expect(parseHandoffDocumentCitations(content).map((citation) => citation.documentId)).toEqual([
      DOC_A,
    ]);
  });

  it('stops at an XML section tag', () => {
    const content = [
      '## Document ids',
      `- \`${DOC_A}@1\` — prd — inside the section`,
      '</handoff-overview>',
      `- \`${DOC_B}@1\` — prd — after the section`,
    ].join('\n');

    expect(parseHandoffDocumentCitations(content).map((citation) => citation.documentId)).toEqual([
      DOC_A,
    ]);
  });

  it('reads CRLF input', () => {
    const content = [
      '## Document ids',
      `- \`${DOC_A}@5\` — review — the verdict`,
      '',
      '## Escalation items',
    ].join('\r\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([
      { documentId: DOC_A, version: 5, kind: 'review', description: 'the verdict' },
    ]);
  });

  it('leaves the kind and description undefined for a citation-only line', () => {
    const content = ['## Document ids', `- \`${DOC_A}@7\``].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([{ documentId: DOC_A, version: 7 }]);
  });

  it('ignores a plan phase reference', () => {
    const content = [
      '## Documents',
      `- \`${DOC_A}#P1\` — plan — architect — the phases this package carries`,
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([]);
  });

  it('reads the citation list inside a presentation fence', () => {
    const content = [
      '```markdown',
      '## Summary',
      'Done.',
      '',
      '## Document ids',
      `- \`${DOC_A}@2\` — note — the delivery report`,
      '```',
    ].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([
      { documentId: DOC_A, version: 2, kind: 'note', description: 'the delivery report' },
    ]);
  });

  it('ignores a line without a long-enough id', () => {
    const content = ['## Document ids', '- a3@2 — prd — too short to be an artifact id'].join('\n');

    expect(parseHandoffDocumentCitations(content)).toEqual([]);
  });
});
