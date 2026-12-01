import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConvexError } from 'convex/values';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentVersionEntry, DocumentViewEntry } from './documentPresentation';
import { DocumentViewer, type DocumentViewerTarget } from './DocumentViewer';

vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { documents: { get: 'documents.get' }, artifacts: { getVersions: 'artifacts.getVersions' } },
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

function version(id: string, number: number, mimeType = 'text/markdown'): DocumentVersionEntry {
  return {
    _id: id,
    version: number,
    createdAt: number,
    mimeType,
    content: `# Release notes v${number}`,
    isLatest: false,
  };
}

const CHAIN: DocumentVersionEntry[] = [
  { ...version('a3', 3), isLatest: true },
  version('a2', 2),
  version('a1', 1),
];

const DOC: DocumentViewEntry = {
  id: 'a3',
  kind: 'prd',
  ownerRole: 'product-manager',
  version: 3,
  createdAt: 3,
  content: '# Release notes v3',
  groupId: 'group-1',
  latestVersion: 3,
  stale: true,
};

const TARGET: DocumentViewerTarget = {
  chatroomId: 'room-1' as never,
  documentId: 'doc-1',
  expectVersion: 1,
  label: 'Release notes',
  kind: 'prd',
  authorRole: 'product-manager',
};

let docResult: unknown;
let versionsResult: unknown;

function mockQueries() {
  vi.mocked(useSessionQuery).mockClear();
  vi.mocked(useSessionQuery).mockImplementation(((query: unknown) => {
    if (query === 'documents.get') {
      if (docResult instanceof Error) throw docResult;
      return docResult;
    }
    if (query === 'artifacts.getVersions') return versionsResult;
    return undefined;
  }) as never);
}

function renderViewer(target: DocumentViewerTarget = TARGET) {
  return render(<DocumentViewer isOpen onClose={() => undefined} target={target} />);
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  docResult = DOC;
  versionsResult = CHAIN;
  mockQueries();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DocumentViewer', () => {
  it('shows a loading skeleton until the document resolves', () => {
    docResult = undefined;
    versionsResult = undefined;
    renderViewer();

    expect(screen.getByRole('status', { name: 'Loading document' })).toBeInTheDocument();
    expect(screen.queryByTestId('document-version-trigger')).not.toBeInTheDocument();
    expect(screen.queryByTestId('document-version-static')).not.toBeInTheDocument();
  });

  it('renders the latest content and citation without a notice when nothing is stale', () => {
    docResult = {
      ...DOC,
      id: 'a1',
      version: 1,
      createdAt: 1,
      content: '# Release notes v1',
      latestVersion: 1,
      stale: false,
    };
    versionsResult = [{ ...version('a1', 1), isLatest: true }];
    renderViewer({ ...TARGET, expectVersion: 1 });

    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v1');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a1@1');
    expect(screen.getByTestId('document-version-static')).toHaveTextContent('v1 (latest)');
    expect(screen.queryByTestId('document-citation-resolution')).not.toBeInTheDocument();
    expect(screen.queryByText('Newer version exists')).not.toBeInTheDocument();
  });

  it('shows the latest content and the newer-version notice for a stale citation', () => {
    renderViewer();

    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v3');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a3@3');
    // The `Newer version exists` notice already states the relationship, so no resolution line.
    expect(screen.queryByTestId('document-citation-resolution')).not.toBeInTheDocument();
    expect(screen.getByText('Newer version exists')).toBeInTheDocument();
    expect(screen.getByText(/You opened version 1/)).toBeInTheDocument();
    expect(screen.getByText(/now at version 3/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View version 1' })).toBeInTheDocument();
  });

  it('pins an older version and returns to the latest', async () => {
    renderViewer();

    await userEvent.click(screen.getByRole('button', { name: 'View version 1' }));
    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v1');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a1@1');
    expect(screen.getByTestId('document-citation-resolution')).toHaveTextContent(
      'Resolves to v3 (current version)'
    );
    expect(screen.getByText('Viewing an older version')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show latest version' }));
    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v3');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a3@3');
    expect(screen.queryByTestId('document-citation-resolution')).not.toBeInTheDocument();
  });

  it('copies the pinned pair for the version on screen, without the resolution', async () => {
    renderViewer();
    await userEvent.click(screen.getByRole('button', { name: 'View version 1' }));

    await userEvent.click(screen.getByTestId('document-copy-citation'));

    expect(writeText).toHaveBeenCalledWith('a1@1');
  });

  it('copies the exact citation token and announces success', async () => {
    renderViewer();

    await userEvent.click(screen.getByTestId('document-copy-citation'));

    expect(writeText).toHaveBeenCalledWith('a3@3');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(screen.getByText('Citation copied')).toBeInTheDocument();
  });

  it('shows Copy failed when the clipboard write rejects', async () => {
    writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderViewer();

    await userEvent.click(screen.getByTestId('document-copy-citation'));

    expect(writeText).toHaveBeenCalledWith('a3@3');
    await waitFor(() => {
      expect(screen.getAllByText('Copy failed').length).toBeGreaterThan(0);
    });
  });

  it('renders not-found for an empty document id without issuing a query', () => {
    renderViewer({ ...TARGET, documentId: '' });

    expect(vi.mocked(useSessionQuery)).not.toHaveBeenCalled();
    expect(screen.getByText('Document unavailable')).toBeInTheDocument();
    expect(screen.getByText('This document is not available in this room.')).toBeInTheDocument();
    expect(screen.getByText('Citation unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('document-citation-resolution')).not.toBeInTheDocument();
    expect(screen.getByTestId('document-retry')).toBeInTheDocument();
  });

  it('renders a not-found failure with the citation and no content', () => {
    docResult = new ConvexError({ code: 'DOCUMENT_NOT_FOUND', message: 'x' });
    renderViewer();

    expect(screen.getByText('Document unavailable')).toBeInTheDocument();
    expect(screen.getByText('This document is not available in this room.')).toBeInTheDocument();
    expect(screen.getByTestId('document-citation')).toHaveTextContent('doc-1@1');
    expect(screen.queryByTestId('document-citation-resolution')).not.toBeInTheDocument();
    expect(screen.getByTestId('document-retry')).toBeInTheDocument();
    expect(screen.queryByTestId('document-markdown')).not.toBeInTheDocument();
  });

  it('renders a generic failure and retries the document on demand', async () => {
    docResult = new Error('boom');
    renderViewer();

    expect(screen.getByText('Document could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('This document could not be loaded. Try again.')).toBeInTheDocument();

    docResult = DOC;
    versionsResult = CHAIN;
    await userEvent.click(screen.getByTestId('document-retry'));

    expect(await screen.findByTestId('document-markdown')).toHaveTextContent('Release notes v3');
  });

  it('shows the stored text when the version is not markdown', () => {
    docResult = { ...DOC, content: '{"rows":[]}' };
    versionsResult = [
      { ...version('a3', 3, 'application/json'), isLatest: true },
      version('a2', 2),
    ];
    renderViewer({ ...TARGET, expectVersion: 3 });

    expect(screen.getByTestId('document-raw-content')).toHaveTextContent('{"rows":[]}');
    expect(
      screen.getByText('Preview unavailable for application/json. Showing the stored text.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('document-markdown')).not.toBeInTheDocument();
  });

  it('renders the empty-content message', () => {
    docResult = { ...DOC, content: '   ' };
    renderViewer({ ...TARGET, expectVersion: 3 });

    expect(screen.getByText('This document has no content.')).toBeInTheDocument();
  });

  it('updates the body and version label when a revise lands', () => {
    const { rerender } = renderViewer({ ...TARGET, expectVersion: 3 });

    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v3');
    expect(screen.getByRole('combobox')).toHaveTextContent('v3 (latest)');

    docResult = { ...DOC, id: 'a4', version: 4, content: '# Release notes v4', latestVersion: 4 };
    versionsResult = [
      { ...version('a4', 4), isLatest: true },
      { ...version('a3', 3), isLatest: false },
      version('a2', 2),
      version('a1', 1),
    ];
    rerender(
      <DocumentViewer isOpen onClose={() => undefined} target={{ ...TARGET, expectVersion: 3 }} />
    );

    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v4');
    expect(screen.getByRole('combobox')).toHaveTextContent('v4 (latest)');
  });
});
