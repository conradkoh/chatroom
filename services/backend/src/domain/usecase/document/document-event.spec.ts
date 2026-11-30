import { describe, expect, it } from 'vitest';

import {
  buildDocumentMessageContent,
  deriveDocumentLabel,
  documentMessageFields,
} from './document-event';
import type { Id } from '../../../../convex/_generated/dataModel';

const BODY_MARKER = 'BODY_MARKER_never_in_the_row';

describe('deriveDocumentLabel', () => {
  it('takes the first unfenced H1', () => {
    expect(deriveDocumentLabel('# Release notes\n\nbody', 'design.md')).toBe('Release notes');
  });

  it('skips a leading YAML frontmatter block', () => {
    expect(deriveDocumentLabel('---\ntitle: ignored\n---\n\n# Release notes\n', 'design.md')).toBe(
      'Release notes'
    );
  });

  it('ignores an H1 inside a fenced code block', () => {
    const content = ['```md', '# Inside the fence', '```', '', '# Real title', '', 'body'].join(
      '\n'
    );
    expect(deriveDocumentLabel(content, 'design.md')).toBe('Real title');
  });

  it('closes a fence only on a run of the same character at least as long', () => {
    const content = ['~~~', '# fenced', '~~~', '# Unfenced title'].join('\n');
    expect(deriveDocumentLabel(content, 'design.md')).toBe('Unfenced title');
  });

  it('strips inline markdown from the heading', () => {
    expect(deriveDocumentLabel('# **Bold** `code`', 'design.md')).toBe('Bold code');
  });

  it('falls through to the next H1 when the first one strips to empty', () => {
    expect(deriveDocumentLabel('# **\n\n# Second title', 'design.md')).toBe('Second title');
  });

  it('truncates at a word boundary with an ellipsis', () => {
    const eightWords =
      'aaaaaaaaa bbbbbbbbb ccccccccc ddddddddd eeeeeeeee fffffffff ggggggggg hhhhhhhhh';
    const content = `# ${eightWords} iiiiiiiii`;
    expect(deriveDocumentLabel(content, 'design.md')).toBe(`${eightWords}…`);
  });

  it('hard-cuts a single long word at the budget', () => {
    const content = `# aaaaa ${'b'.repeat(90)}`;
    expect(deriveDocumentLabel(content, 'design.md')).toBe(`aaaaa ${'b'.repeat(74)}…`);
  });

  it('keeps a label that is exactly the budget', () => {
    const content = `# ${'a'.repeat(80)}`;
    expect(deriveDocumentLabel(content, 'design.md')).toBe('a'.repeat(80));
  });

  it.each([
    ['no heading at all', 'design.md', 'design'],
    ['body without a heading', 'path/to/review-notes.md', 'review-notes'],
    ['body without a heading', 'README', 'README'],
  ])('falls back to the filename stem (%s → %s)', (body, filename, expected) => {
    expect(deriveDocumentLabel(body, filename)).toBe(expected);
  });

  it('falls back to a stable title when neither the content nor the filename yields one', () => {
    expect(deriveDocumentLabel('', '')).toBe('Untitled document');
  });
});

describe('buildDocumentMessageContent', () => {
  it('renders the label line and the citation and nothing else', () => {
    expect(
      buildDocumentMessageContent({
        documentId: 'doc123' as Id<'chatroom_artifacts'>,
        groupId: 'group-1',
        version: 2,
        kind: 'design',
        label: 'Release notes',
      })
    ).toBe('**Release notes** (design, version 2)\n\nCite as: doc123@2');
  });
});

describe('documentMessageFields', () => {
  it('returns the complete insert payload with the role normalised', () => {
    expect(
      documentMessageFields({
        chatroomId: 'room1' as Id<'chatroom_rooms'>,
        senderRole: 'Architect',
        kind: 'design',
        content: `# Release notes\n\n${BODY_MARKER}\n`,
        filename: 'design.md',
        documentId: 'doc123' as Id<'chatroom_artifacts'>,
        groupId: 'group-1',
        version: 1,
      })
    ).toEqual({
      chatroomId: 'room1',
      senderRole: 'architect',
      type: 'document',
      content: '**Release notes** (design, version 1)\n\nCite as: doc123@1',
      documentId: 'doc123',
      documentGroupId: 'group-1',
      documentVersion: 1,
      documentKind: 'design',
      documentLabel: 'Release notes',
    });
  });
});
