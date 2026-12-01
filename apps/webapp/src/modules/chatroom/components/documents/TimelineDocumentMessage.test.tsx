import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TimelineDocumentMessage } from './TimelineDocumentMessage';
import type { Message } from '../../types/message';
import { formatTimestamp } from '../../utils/chatroomTimestamp';

vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { fileAttachments: { getFileUrls: 'fileAttachments.getFileUrls' } },
}));
vi.mock('./DocumentViewer', () => ({
  DocumentViewer: ({ isOpen, target }: { isOpen: boolean; target: unknown }) => (
    <div
      data-testid="document-viewer-mock"
      data-open={String(isOpen)}
      data-target={JSON.stringify(target)}
    />
  ),
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const DOCUMENT_MESSAGE: Message = {
  _id: 'document-1',
  type: 'document',
  senderRole: 'product-manager',
  content: '**Release notes** (prd, version 2)\n\nCite as: a2@2',
  _creationTime: 1_000,
  documentId: 'a2',
  documentGroupId: 'group-1',
  documentVersion: 2,
  documentKind: 'prd',
  documentLabel: 'Release notes',
};

const REVIEW_PASS: Message = {
  ...DOCUMENT_MESSAGE,
  _id: 'document-review-pass',
  senderRole: 'reviewer',
  content: '**review** (review, version 1)\n\nCite as: r1@1',
  documentId: 'r1',
  documentVersion: 1,
  documentKind: 'review',
  documentLabel: 'review',
  documentPreview: {
    version: 1,
    text: [
      '## Verdict',
      '',
      'PASS — 2 findings: the preview budget is per returned batch.',
      '',
      '## Findings',
      '',
      '- The oldest row loses its text first.',
    ].join('\n'),
    truncated: false,
  },
};

const REVIEW_FAIL: Message = {
  ...REVIEW_PASS,
  _id: 'document-review-fail',
  documentId: 'r2',
  documentPreview: {
    version: 1,
    text: [
      '## Verdict',
      '',
      'FAIL — 1 finding: the title keeps a code chip.',
      '',
      '## Findings',
      '',
      '- Flatten the leading heading.',
    ].join('\n'),
    truncated: false,
  },
};

const PASS_PREVIEW =
  'PASS — 2 findings: the preview budget is per returned batch. The oldest row loses its text first.';
const FAIL_PREVIEW = 'FAIL — 1 finding: the title keeps a code chip. Flatten the leading heading.';

beforeEach(() => {
  vi.mocked(useSessionQuery).mockReset();
});

function targetOf(mock: HTMLElement): Record<string, unknown> {
  return JSON.parse(mock.getAttribute('data-target') ?? '{}') as Record<string, unknown>;
}

describe('TimelineDocumentMessage', () => {
  it('renders the collapsed record row from the message fields', () => {
    render(<TimelineDocumentMessage message={DOCUMENT_MESSAGE} chatroomId="room-1" />);

    const row = screen.getByTestId('timeline-team-message');
    expect(row).toHaveAttribute('data-message-type', 'document');

    const badge = screen.getByTestId('document-kind-badge');
    expect(badge).toHaveTextContent('PRD');
    expect(badge).toHaveAttribute('data-kind', 'prd');

    expect(screen.getByTestId('timeline-document-label')).toHaveTextContent('Release notes');
    expect(screen.getByTestId('timeline-document-version')).toHaveTextContent('v2');
    expect(screen.getByTestId('timeline-message-header-route')).toHaveTextContent(
      'product-manager'
    );
    expect(screen.getByText(formatTimestamp(1_000))).toBeInTheDocument();
  });

  it('mounts no viewer and runs no query before the first click', () => {
    render(<TimelineDocumentMessage message={DOCUMENT_MESSAGE} chatroomId="room-1" />);

    expect(screen.queryByTestId('document-viewer-mock')).not.toBeInTheDocument();
    expect(useSessionQuery).not.toHaveBeenCalled();
  });

  it('exposes the record-bar trigger contract', () => {
    render(<TimelineDocumentMessage message={DOCUMENT_MESSAGE} chatroomId="room-1" />);

    const trigger = screen.getByTestId('timeline-document-trigger');
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-label', 'Show full document: Release notes');
    expect(trigger).not.toHaveAttribute('aria-expanded');
    expect(trigger).not.toHaveAttribute('data-state');
  });

  it('opens the viewer with the row target after a click', async () => {
    render(<TimelineDocumentMessage message={DOCUMENT_MESSAGE} chatroomId="room-1" />);

    await userEvent.click(screen.getByTestId('timeline-document-trigger'));

    const viewer = screen.getByTestId('document-viewer-mock');
    expect(viewer).toHaveAttribute('data-open', 'true');
    expect(targetOf(viewer)).toEqual({
      chatroomId: 'room-1',
      documentId: 'a2',
      expectVersion: 2,
      label: 'Release notes',
      kind: 'prd',
      authorRole: 'product-manager',
    });
  });

  it('renders a long label truncated by CSS with the full text in the title', () => {
    const longLabel = 'L'.repeat(200);
    render(
      <TimelineDocumentMessage
        message={{ ...DOCUMENT_MESSAGE, documentLabel: longLabel }}
        chatroomId="room-1"
      />
    );

    const label = screen.getByTestId('timeline-document-label');
    expect(label).toHaveTextContent(longLabel);
    expect(label).toHaveAttribute('title', longLabel);
  });

  it('falls back to Untitled document for a row without an id, version or label', async () => {
    render(
      <TimelineDocumentMessage
        message={{
          ...DOCUMENT_MESSAGE,
          documentId: undefined,
          documentVersion: undefined,
          documentLabel: undefined,
        }}
        chatroomId="room-1"
      />
    );

    expect(screen.getByTestId('timeline-document-label')).toHaveTextContent('Untitled document');
    expect(screen.queryByTestId('timeline-document-version')).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId('timeline-document-trigger'));

    const target = targetOf(screen.getByTestId('document-viewer-mock'));
    expect(target.documentId).toBe('');
    expect(target.expectVersion).toBeUndefined();
  });

  it('keeps the frozen label when only the kind is missing', () => {
    render(
      <TimelineDocumentMessage
        message={{ ...DOCUMENT_MESSAGE, documentKind: undefined }}
        chatroomId="room-1"
      />
    );

    expect(screen.getByTestId('timeline-document-label')).toHaveTextContent('Release notes');
    expect(
      within(screen.getByTestId('document-kind-badge')).getByText('DOCUMENT')
    ).toBeInTheDocument();
  });

  it('distinguishes two same-label review rows by their preview text alone', () => {
    render(
      <>
        <TimelineDocumentMessage message={REVIEW_PASS} chatroomId="room-1" />
        <TimelineDocumentMessage message={REVIEW_FAIL} chatroomId="room-1" />
      </>
    );

    const labels = screen.getAllByTestId('timeline-document-label');
    expect(labels.map((label) => label.textContent)).toEqual(['review', 'review']);
    expect(labels[0]).toHaveAttribute('title', 'review');

    const previews = screen.getAllByTestId('timeline-document-preview');
    expect(previews).toHaveLength(2);
    expect(previews[0].textContent).toBe(PASS_PREVIEW);
    expect(previews[1].textContent).toBe(FAIL_PREVIEW);
    for (const preview of previews) {
      expect(preview.textContent).not.toContain('Verdict');
      expect(preview.textContent).not.toContain('Findings');
      expect(preview.querySelector('code, strong, a, button')).toBeNull();
      expect(preview).toHaveClass('min-h-8');
      expect(preview).toHaveAttribute('title');
    }
  });

  it('renders inline markdown in the projection as plain text inside the one bar button', () => {
    const message: Message = {
      ...REVIEW_PASS,
      documentPreview: {
        version: 1,
        text: '## Verdict\n\n**PASS** — see `status` and [the docs](https://example.com/docs).',
        truncated: false,
      },
    };
    render(<TimelineDocumentMessage message={message} chatroomId="room-1" />);

    const preview = screen.getByTestId('timeline-document-preview');
    expect(preview.textContent).toBe('PASS — see status and the docs.');
    expect(preview.querySelector('code, strong, a')).toBeNull();
    expect(within(screen.getByTestId('timeline-team-message')).getAllByRole('button')).toHaveLength(
      1
    );
  });

  it('describes the bar with the preview text, never with the label', () => {
    render(<TimelineDocumentMessage message={REVIEW_PASS} chatroomId="room-1" />);

    const trigger = screen.getByTestId('timeline-document-trigger');
    const preview = screen.getByTestId('timeline-document-preview');
    expect(trigger.getAttribute('aria-describedby')).toBe(preview.id);
    expect(preview.textContent).toBe(PASS_PREVIEW);
    expect(preview.textContent).not.toBe(screen.getByTestId('timeline-document-label').textContent);
    expect(trigger).toHaveAttribute('aria-label', 'Show full document: review');
  });

  it('keeps the reserved preview slot and drops the description when the preview is absent', async () => {
    render(
      <TimelineDocumentMessage
        message={{ ...DOCUMENT_MESSAGE, documentPreview: undefined }}
        chatroomId="room-1"
      />
    );

    const preview = screen.getByTestId('timeline-document-preview');
    expect(preview.textContent).toBe('');
    expect(preview).toHaveClass('min-h-8');
    expect(preview).not.toHaveAttribute('title');
    expect(preview).toHaveAttribute('aria-hidden', 'true');
    const trigger = screen.getByTestId('timeline-document-trigger');
    expect(trigger).not.toHaveAttribute('aria-describedby');
    expect(trigger).toHaveAttribute('aria-label', 'Show full document: Release notes');
    expect(screen.getByTestId('timeline-document-label')).toHaveTextContent('Release notes');

    await userEvent.click(trigger);
    expect(screen.getByTestId('document-viewer-mock')).toHaveAttribute('data-open', 'true');
  });

  it('renders the same empty slot when the projection converts to no text', () => {
    render(
      <TimelineDocumentMessage
        message={{
          ...DOCUMENT_MESSAGE,
          documentPreview: { version: 2, text: '## Verdict\n\n## Findings', truncated: false },
        }}
        chatroomId="room-1"
      />
    );

    const preview = screen.getByTestId('timeline-document-preview');
    expect(preview.textContent).toBe('');
    expect(preview).toHaveClass('min-h-8');
    expect(preview).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('timeline-document-trigger')).not.toHaveAttribute('aria-describedby');
  });

  it('opens the viewer with the same target from a preview-bearing row', async () => {
    render(<TimelineDocumentMessage message={REVIEW_PASS} chatroomId="room-1" />);

    await userEvent.click(screen.getByTestId('timeline-document-trigger'));

    expect(targetOf(screen.getByTestId('document-viewer-mock'))).toEqual({
      chatroomId: 'room-1',
      documentId: 'r1',
      expectVersion: 1,
      label: 'review',
      kind: 'review',
      authorRole: 'reviewer',
    });
  });
});
