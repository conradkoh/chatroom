import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  DocumentListEntry,
  DocumentVersionEntry,
  DocumentViewEntry,
} from './documentPresentation';
import { DocumentsPanel } from './DocumentsPanel';

vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    documents: { list: 'documents.list', get: 'documents.get' },
    artifacts: { getVersions: 'artifacts.getVersions' },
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

const CHATROOM_ID = 'room-1' as never;

let listResult: unknown;
let docResult: unknown;
let versionsResult: unknown;
let queryCalls: { query: unknown; args: unknown }[];

function entry(overrides: Partial<DocumentListEntry> & { id: string }): DocumentListEntry {
  return {
    groupId: `group-${overrides.id}`,
    kind: 'note',
    ownerRole: 'builder',
    version: 1,
    createdAt: 1_000,
    ...overrides,
  };
}

const ENTRIES: DocumentListEntry[] = [
  entry({
    id: 'doc-prd',
    kind: 'prd',
    ownerRole: 'product-manager',
    version: 2,
    createdAt: 4_000,
    description: 'Release notes',
  }),
  entry({
    id: 'doc-design',
    kind: 'design',
    ownerRole: 'architect',
    version: 3,
    createdAt: 3_000,
    filename: 'path/to/handoff-notes.md',
  }),
  entry({ id: 'doc-note', kind: 'note', ownerRole: 'builder', version: 1, createdAt: 2_000 }),
  entry({
    id: 'doc-review',
    kind: 'review',
    ownerRole: 'reviewer',
    version: 1,
    createdAt: 1_000,
    filename: 'review.md',
  }),
];

function view(overrides: Partial<DocumentViewEntry> & { id: string }): DocumentViewEntry {
  return {
    kind: 'note',
    ownerRole: 'builder',
    version: 1,
    createdAt: 1_000,
    content: '# Body',
    groupId: `group-${overrides.id}`,
    latestVersion: 1,
    stale: false,
    ...overrides,
  };
}

function chain(id: string, versions: number[]): DocumentVersionEntry[] {
  const latest = Math.max(...versions);
  return versions
    .slice()
    .sort((left, right) => right - left)
    .map((version) => ({
      _id: version === latest ? id : `${id}-v${version}`,
      version,
      createdAt: 1_000 * version,
      mimeType: 'text/markdown',
      content: `# Body v${version}`,
      isLatest: version === latest,
    }));
}

function mockQueries() {
  vi.mocked(useSessionQuery).mockImplementation(((query: unknown, args: unknown) => {
    queryCalls.push({ query, args });
    if (query === 'documents.list') {
      if (listResult instanceof Error) throw listResult;
      return listResult;
    }
    if (query === 'documents.get') {
      if (docResult instanceof Error) throw docResult;
      return docResult;
    }
    if (query === 'artifacts.getVersions') return versionsResult;
    return undefined;
  }) as never);
}

function renderPanel() {
  return render(<DocumentsPanel chatroomId={CHATROOM_ID} />);
}

function sidebarRows() {
  return screen.queryAllByTestId('documents-sidebar-row');
}

beforeEach(() => {
  listResult = ENTRIES;
  docResult = undefined;
  versionsResult = undefined;
  queryCalls = [];
  mockQueries();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DocumentsPanel', () => {
  it('shows a loading skeleton and an unknown count until the list resolves', () => {
    listResult = undefined;
    renderPanel();

    expect(screen.getByRole('status', { name: 'Loading documents' })).toBeInTheDocument();
    expect(screen.getByText('Documents (…)')).toBeInTheDocument();
    expect(screen.queryByText('No documents in this room yet')).not.toBeInTheDocument();
  });

  it('shows the empty state for a room with no documents', () => {
    listResult = [];
    renderPanel();

    expect(screen.getByText('Documents (0)')).toBeInTheDocument();
    expect(screen.getByText('No documents in this room yet')).toBeInTheDocument();
    expect(sidebarRows()).toHaveLength(0);
  });

  it('previews the three newest documents and counts the overflow', () => {
    renderPanel();

    const rows = sidebarRows();
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.getAttribute('data-document-id'))).toEqual([
      'doc-prd',
      'doc-design',
      'doc-note',
    ]);
    expect(screen.getByText('Documents (4)')).toBeInTheDocument();
    expect(screen.getByText('View More (1 more items)')).toBeInTheDocument();

    const first = within(rows[0]!);
    expect(first.getByText('PRD')).toBeInTheDocument();
    expect(first.getByText('product-manager')).toBeInTheDocument();
    expect(first.getByText('v2')).toBeInTheDocument();
    expect(first.getByText('Release notes')).toBeInTheDocument();
  });

  it('derives the row label from description, then filename stem, then the kind', () => {
    listResult = [
      entry({ id: 'a', kind: 'prd', filename: 'a.md', description: 'Release notes' }),
      entry({ id: 'b', kind: 'design', filename: 'path/to/handoff-notes.md' }),
      entry({ id: 'c', kind: 'ux-design' }),
    ];
    renderPanel();

    const labels = screen.getAllByTestId('documents-row-label').map((node) => node.textContent);
    expect(labels).toEqual(['Release notes', 'handoff-notes', 'UX DESIGN']);
  });

  it('renders the label a canonical publish wrote instead of the kind', () => {
    listResult = [
      entry({ id: 'prd-a', kind: 'prd', description: 'PRD: Documents in the room' }),
      entry({ id: 'prd-b', kind: 'prd', description: 'PRD: Second document' }),
    ];
    renderPanel();

    const labels = screen.getAllByTestId('documents-row-label').map((node) => node.textContent);
    expect(labels).toEqual(['PRD: Documents in the room', 'PRD: Second document']);
  });

  it('renders a legacy row with no special casing', () => {
    listResult = [entry({ id: 'legacy', kind: 'note', ownerRole: 'unknown' })];
    renderPanel();

    const [row] = sidebarRows();
    expect(within(row!).getByTestId('document-kind-badge')).toHaveTextContent('NOTE');
    expect(within(row!).getByText('unknown')).toBeInTheDocument();
  });

  it('reads only the addressed room with the backend cap', () => {
    renderPanel();

    expect(queryCalls).toContainEqual({
      query: 'documents.list',
      args: { chatroomId: CHATROOM_ID, limit: 100 },
    });
    expect(
      queryCalls
        .filter((call) => call.query === 'documents.list')
        .map((call) => (call.args as { chatroomId: string }).chatroomId)
    ).toEqual([CHATROOM_ID]);
  });

  it('opens the shared viewer for the clicked preview row', async () => {
    docResult = view({ id: 'doc-prd', kind: 'prd', ownerRole: 'product-manager', version: 2 });
    versionsResult = chain('doc-prd', [1, 2]);
    renderPanel();

    await userEvent.click(sidebarRows()[0]!);

    expect(screen.getByTestId('document-viewer-title')).toHaveTextContent('Release notes');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('doc-prd@2');
    expect(queryCalls).toContainEqual({
      query: 'documents.get',
      args: { chatroomId: CHATROOM_ID, documentId: 'doc-prd', expectVersion: 2 },
    });
  });

  it('opens the full list from View More without opening the viewer', async () => {
    renderPanel();

    await userEvent.click(screen.getByText('View More (1 more items)'));

    expect(screen.getAllByTestId('documents-list-row')).toHaveLength(4);
    expect(screen.queryByTestId('document-markdown')).not.toBeInTheDocument();
  });

  it('closes the modal when a list row opens the viewer', async () => {
    docResult = view({ id: 'doc-prd', kind: 'prd', ownerRole: 'product-manager', version: 2 });
    versionsResult = chain('doc-prd', [1, 2]);
    renderPanel();
    await userEvent.click(screen.getByText('View More (1 more items)'));

    await userEvent.click(screen.getAllByTestId('documents-list-row')[0]!);

    expect(screen.getByTestId('document-viewer-title')).toHaveTextContent('Release notes');
    expect(screen.queryAllByTestId('documents-list-row')).toHaveLength(0);
  });

  it('keeps a capped list honest in the header, the footer and the modal', async () => {
    listResult = Array.from({ length: 100 }, (_, index) =>
      entry({ id: `doc-${index}`, description: `Doc ${index}`, createdAt: 10_000 - index })
    );
    renderPanel();

    expect(screen.getByText('Documents (100+)')).toBeInTheDocument();
    const viewMore = screen.getByRole('button', { name: 'View More' });
    expect(viewMore).toBeInTheDocument();

    await userEvent.click(viewMore);

    expect(screen.getAllByTestId('documents-list-row')).toHaveLength(100);
    expect(screen.getByText('Showing the 100 most recent documents.')).toBeInTheDocument();
  });

  it('shows an inline error with Retry and recovers the section', async () => {
    listResult = new Error('boom');
    renderPanel();

    expect(screen.getByText('Documents could not be loaded.')).toBeInTheDocument();
    expect(screen.getByText('Documents (—)')).toBeInTheDocument();

    listResult = [entry({ id: 'a' }), entry({ id: 'b' })];
    await userEvent.click(screen.getByTestId('documents-retry'));

    expect(sidebarRows()).toHaveLength(2);
    expect(screen.queryByText('Documents could not be loaded.')).not.toBeInTheDocument();
  });

  it('reacts to a publish without remounting the section', () => {
    const { rerender } = renderPanel();
    const section = screen.getByTestId('documents-sidebar-section');
    expect(screen.getByText('Documents (4)')).toBeInTheDocument();

    listResult = [
      entry({ id: 'doc-new', description: 'Handoff notes C', createdAt: 5_000 }),
      ...ENTRIES,
    ];
    rerender(<DocumentsPanel chatroomId={CHATROOM_ID} />);

    expect(screen.getByTestId('documents-sidebar-section')).toBe(section);
    expect(screen.getByText('Documents (5)')).toBeInTheDocument();
    expect(sidebarRows()[0]).toHaveTextContent('Handoff notes C');
  });
});
