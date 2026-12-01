import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentVersionEntry, DocumentViewEntry } from './documentPresentation';
import type { Message } from '../../types/message';
import { TimelineTeamMessage } from '../timeline/TimelineTeamMessage';

vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    documents: { get: 'documents.get' },
    artifacts: { getVersions: 'artifacts.getVersions' },
    fileAttachments: { getFileUrls: 'fileAttachments.getFileUrls' },
  },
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

Element.prototype.scrollIntoView = vi.fn();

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
  documentPreview: {
    version: 2,
    text: '# Release notes v2\n\n## Requirements\n\n- Ship it.\n- Do not scroll the feed.',
    truncated: false,
  },
};

const DOC: DocumentViewEntry = {
  id: 'a3',
  kind: 'prd',
  ownerRole: 'product-manager',
  version: 3,
  createdAt: 3,
  content: '# Release notes v3\n\n## Requirements\n\n- Ship it.',
  groupId: 'group-1',
  latestVersion: 3,
  stale: true,
};

const CHAIN: DocumentVersionEntry[] = [
  {
    _id: 'a3',
    version: 3,
    createdAt: 3,
    mimeType: 'text/markdown',
    content: DOC.content,
    isLatest: true,
  },
  {
    _id: 'a2',
    version: 2,
    createdAt: 2,
    mimeType: 'text/markdown',
    content: '# Release notes v2',
    isLatest: false,
  },
  {
    _id: 'a1',
    version: 1,
    createdAt: 1,
    mimeType: 'text/markdown',
    content: '# Release notes v1',
    isLatest: false,
  },
];

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.mocked(useSessionQuery).mockImplementation(((query: unknown) => {
    if (query === 'documents.get') return DOC;
    if (query === 'artifacts.getVersions') return CHAIN;
    return undefined;
  }) as never);
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

describe('document timeline flow', () => {
  it('renders a document row, opens it and shows the stored markdown with its citation', async () => {
    render(<TimelineTeamMessage message={DOCUMENT_MESSAGE} chatroomId="room-1" collapsible />);

    expect(screen.getByTestId('document-kind-badge')).toHaveTextContent('PRD');
    expect(screen.getByTestId('timeline-document-label')).toHaveTextContent('Release notes');
    expect(screen.getByTestId('timeline-document-version')).toHaveTextContent('v2');
    expect(screen.queryByTestId('document-markdown')).not.toBeInTheDocument();

    const preview = screen.getByTestId('timeline-document-preview');
    expect(preview.textContent).toBe('Ship it. Do not scroll the feed.');
    expect(preview.querySelector('code, strong, a')).toBeNull();

    await userEvent.click(screen.getByTestId('timeline-document-trigger'));

    expect(screen.getByTestId('document-viewer-title')).toHaveTextContent('Release notes');
    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Requirements');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a3@3');
    expect(screen.getByText('Newer version exists')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('document-copy-citation'));
    expect(writeText).toHaveBeenCalledWith('a3@3');
  });
});
