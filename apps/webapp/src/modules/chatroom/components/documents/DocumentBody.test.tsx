import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DocumentBody } from './DocumentBody';

/**
 * Triage regression coverage for the reported "title renders oddly" symptom.
 *
 * `mn793yw45a9t35d57b2av8zcrs8k884p` in chatroom jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2 is a
 * design document whose first line is `# Trio coordinator handoff budget to ` + a
 * backtick-quoted `specifier`. Its stored timeline label is the plain string
 * `Trio coordinator handoff budget to specifier` (no backticks), so the code chip the
 * reporter saw came from the document *body's* markdown, rendered here by react-markdown
 * — not from `documentLabel`.
 *
 * The reader now flattens only that leading heading's inline markup, so the title reads as one
 * plain run while every body code span keeps its chip. The first assertion is a precondition on
 * the fixture (it really does carry a backtick-quoted word); the rest is the reporter's outcome.
 */
const TITLE_WITH_CODE_SPAN = [
  '# Trio coordinator handoff budget to `specifier`',
  '',
  '## Summary',
  '',
  'The trio coordinator must work within a named budget.',
  '',
  '## Details',
  '',
  'Inline `status` and **bold** prose keep their rendering.',
].join('\n');

describe('DocumentBody title markdown', () => {
  it('renders a backtick-quoted word in the H1 as ordinary title text', () => {
    // Source precondition: the fixture really does carry a backtick-quoted word.
    expect(TITLE_WITH_CODE_SPAN).toContain('`specifier`');

    render(<DocumentBody content={TITLE_WITH_CODE_SPAN} mimeType="text/markdown" />);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Trio coordinator handoff budget to specifier');
    expect(heading.querySelector('code')).toBeNull();
    expect(screen.queryByText('specifier', { selector: 'code' })).toBeNull();

    // The fix is scoped to the leading heading: ordinary body code keeps its chip.
    expect(screen.getByText('status').tagName).toBe('CODE');
  });

  it('keeps a later heading and a body code span rendering normally', () => {
    render(
      <DocumentBody
        content={'## First\n\nPlain.\n\n# Later `title`\n\nBody `status`.'}
        mimeType="text/markdown"
      />
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('First');
    const later = screen.getByRole('heading', { level: 1 });
    expect(later).toHaveTextContent('Later title');
    expect(later.querySelector('code')).not.toBeNull();
    expect(screen.getByText('status').tagName).toBe('CODE');
  });

  it('leaves a document that starts at ## Verdict unchanged', () => {
    render(<DocumentBody content={'## Verdict\n\nPASS'} mimeType="text/markdown" />);

    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Verdict');
  });

  it('leaves prose-first content unchanged', () => {
    render(
      <DocumentBody
        content={'Intro line.\n\n# Later `title`\n\nBody `status`.'}
        mimeType="text/markdown"
      />
    );

    const later = screen.getByRole('heading', { level: 1 });
    expect(later).toHaveTextContent('Later title');
    expect(later.querySelector('code')).not.toBeNull();
  });

  it('leaves unclosed frontmatter unchanged', () => {
    render(
      <DocumentBody content={'---\ntitle: x\n# A `code` title\n\nBody.'} mimeType="text/markdown" />
    );

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('A code title');
    expect(heading.querySelector('code')).not.toBeNull();
  });

  it('flattens an H1 that follows a closed frontmatter block', () => {
    render(
      <DocumentBody
        content={'---\ntitle: x\n---\n# A `code` title\n\nBody `status`.'}
        mimeType="text/markdown"
      />
    );

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('A code title');
    expect(heading.querySelector('code')).toBeNull();
    expect(screen.getByText('status').tagName).toBe('CODE');
  });

  it('renders a leading fenced block as code, not as a heading', () => {
    render(
      <DocumentBody content={'```markdown\n# A `code` title\n```'} mimeType="text/markdown" />
    );

    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });
});
