/**
 * document view-template — Unit Tests
 *
 * Static command: no auth, no backend. The PRD skeleton is asserted as a literal
 * and must also pass the backend PRD parser, so the printed template is publishable
 * as-is. The parity matrix proves the CLI prints the same text the webapp reads from
 * the canonical renderer.
 */

import { viewDocumentTemplate } from '@workspace/backend/prompts/cli/document/view-template.js';
import {
  describeDocumentAuthors,
  DOCUMENT_READ_KINDS,
} from '@workspace/backend/src/domain/entities/document.js';
import { parsePrd } from '@workspace/backend/src/domain/prd/parse-prd.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { printDocumentViewTemplate } from './view-template.js';
import { printGroundingViewTemplate } from '../grounding/view-template.js';
import { printPlanViewTemplate } from '../plan/view-template.js';

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function stdout(): string {
  return logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function capture(run: () => void): string {
  logSpy.mockClear();
  run();
  return stdout();
}

const PRD_SKELETON = [
  '# PRD: <title>',
  '',
  '## Summary',
  '',
  '- <the product outcome, in one paragraph>',
  '',
  '## Problem statement',
  '',
  '- <the problem this solves>',
  '',
  '## Requirements',
  '',
  '### R1 — <requirement title>',
  '',
  '- <what the requirement asks for, in observable terms>',
  '',
  '## In scope',
  '',
  '- <what this document covers>',
  '',
  '## Out of scope',
  '',
  '- None observed.',
  '',
  '## Consistency with existing functionality',
  '',
  '- <how this fits the existing product>',
  '',
  '## UI and UX review',
  '',
  '- No UI surface: no uiux-engineer design needed.',
  '',
  '## Product decisions made',
  '',
  '- <decisions already made>',
  '',
  '## Open questions for the user',
  '',
  '- None observed.',
].join('\n');

describe('printDocumentViewTemplate', () => {
  test('prints the PRD skeleton exactly, and the skeleton parses as a PRD', () => {
    const ok = printDocumentViewTemplate('prd');

    expect(ok).toBe(true);
    expect(stdout()).toBe(PRD_SKELETON);
    expect(parsePrd(stdout()).ok).toBe(true);
  });

  test('prints the coding standards audit skeleton through the CLI command', () => {
    const ok = printDocumentViewTemplate('coding-standards-audit');

    expect(ok).toBe(true);
    expect(stdout().split('\n')[0]).toBe('# Coding standards audit: <title>');
    expect(
      stdout()
        .split('\n')
        .filter((line) => line.startsWith('## '))
    ).toEqual([
      '## Scope and assumptions',
      '## Requirements and evidence',
      '## Verification actually run',
      '## Decisions and tradeoffs',
      '## Deviations',
      '## Tech debt',
      '## Unverified',
    ]);
  });

  test('prints the owner roles and the three command lines for a non-PRD kind', () => {
    const ok = printDocumentViewTemplate('design', { cli: 'chatroom breakout' });

    expect(ok).toBe(true);
    const output = stdout();
    expect(output).toContain('Document kind: design');
    expect(output).toContain('Owner roles: architect, prompt-engineer');
    expect(output).toContain(
      'Publish: chatroom breakout document publish --kind design --from-file <path|->'
    );
    expect(output).toContain(
      'Revise: chatroom breakout document revise --document-id <id> --from-file <path|->'
    );
    expect(output).toContain('Read: chatroom breakout document read --document-id <id>');
  });

  test('prints the exact five-line guidance for every guidance kind', () => {
    for (const kind of ['design', 'ux-design', 'research', 'review', 'note'] as const) {
      const expected = [
        `Document kind: ${kind}`,
        `Owner roles: ${describeDocumentAuthors(kind)}`,
        `Publish: chatroom document publish --kind ${kind} --from-file <path|->`,
        `Revise: chatroom document revise --document-id <id> --from-file <path|->`,
        `Read: chatroom document read --document-id <id>`,
      ].join('\n');

      expect(
        capture(() => printDocumentViewTemplate(kind)),
        kind
      ).toBe(expected);
    }

    expect(capture(() => printDocumentViewTemplate('note'))).toContain(
      'Owner roles: any agent role'
    );
  });

  test('renames the invocation for a breakout CLI and normalizes the kind', () => {
    const breakout = capture(() =>
      printDocumentViewTemplate('  DESIGN ', { cli: 'chatroom breakout' })
    );

    expect(breakout).toBe(
      [
        'Document kind: design',
        'Owner roles: architect, prompt-engineer',
        'Publish: chatroom breakout document publish --kind design --from-file <path|->',
        'Revise: chatroom breakout document revise --document-id <id> --from-file <path|->',
        'Read: chatroom breakout document read --document-id <id>',
      ].join('\n')
    );

    expect(capture(() => printDocumentViewTemplate('  Prd '))).toBe(PRD_SKELETON);
  });

  test('rejects plan and grounding, which are message types, not publishable kinds', () => {
    for (const kind of ['plan', 'grounding']) {
      logSpy.mockClear();
      errorSpy.mockClear();
      const ok = printDocumentViewTemplate(kind);

      expect(ok, kind).toBe(false);
      expect(stderr(), kind).toContain('INVALID_DOCUMENT_KIND');
      expect(stdout(), kind).toBe('');
    }
  });

  test('rejects an unknown or prototype-named kind', () => {
    for (const kind of ['widget', 'constructor']) {
      logSpy.mockClear();
      errorSpy.mockClear();
      const ok = printDocumentViewTemplate(kind);

      expect(ok, kind).toBe(false);
      expect(stderr(), kind).toContain('INVALID_DOCUMENT_KIND');
      expect(stdout(), kind).toBe('');
    }
  });

  test('matches the canonical renderer for all eight readable kinds (CLI ↔ webapp parity)', () => {
    for (const kind of DOCUMENT_READ_KINDS) {
      const expected = viewDocumentTemplate(kind)?.text;
      expect(expected, kind).toBeTruthy();
      const printed =
        kind === 'plan'
          ? capture(() => printPlanViewTemplate())
          : kind === 'grounding'
            ? capture(() => printGroundingViewTemplate())
            : capture(() => printDocumentViewTemplate(kind));
      expect(printed, kind).toBe(expected);
    }
  });
});
