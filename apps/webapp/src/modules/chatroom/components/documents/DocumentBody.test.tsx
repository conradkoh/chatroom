import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DocumentBody } from './DocumentBody';

/**
 * Triage regression evidence for the reported "title renders oddly" symptom.
 *
 * `mn793yw45a9t35d57b2av8zcrs8k884p` in chatroom jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2 is a
 * design document whose first line is `# Trio coordinator handoff budget to ` + a
 * backtick-quoted `specifier`. Its stored timeline label is the plain string
 * `Trio coordinator handoff budget to specifier` (no backticks), so the code chip the
 * reporter sees comes from the document *body's* markdown, rendered here by react-markdown
 * — not from `documentLabel`.
 *
 * The first assertion pins the mechanism; the second is the reporter's expectation and is
 * the one this test is expected to fail on until the title is made plain.
 */
const TITLE_WITH_CODE_SPAN = [
  '# Trio coordinator handoff budget to `specifier`',
  '',
  '## Summary',
  '',
  'The trio coordinator must work within a named budget.',
].join('\n');

describe('DocumentBody title markdown', () => {
  it('renders a backtick-quoted word in the H1 as ordinary title text', () => {
    render(<DocumentBody content={TITLE_WITH_CODE_SPAN} mimeType="text/markdown" />);

    const heading = screen.getByRole('heading', { level: 1 });

    // Mechanism today: the word inside the backticks is a `code` element (a smaller
    // monospace chip) sitting inside the heading.
    expect(heading.querySelector('code')?.textContent).toBe('specifier');

    // Reporter's expectation: the title reads as one plain title line.
    expect(heading.querySelector('code')).toBeNull();
  });
});
