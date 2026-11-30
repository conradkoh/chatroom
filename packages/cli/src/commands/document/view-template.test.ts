/**
 * document view-template — Unit Tests
 *
 * Static command: no auth, no backend. The PRD skeleton is asserted as a literal
 * and must also pass the backend PRD parser, so the printed template is publishable
 * as-is.
 */

import { parsePrd } from '@workspace/backend/src/domain/prd/parse-prd.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { printDocumentViewTemplate } from './view-template.js';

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

  test('refuses plan, which is a message type rather than a publishable kind', () => {
    const ok = printDocumentViewTemplate('plan');

    expect(ok).toBe(false);
    expect(stderr()).toContain('INVALID_DOCUMENT_KIND');
    expect(stdout()).toBe('');
  });
});
