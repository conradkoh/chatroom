import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  DocumentListEntry,
  DocumentVersionEntry,
  DocumentViewEntry,
} from './documentPresentation';
import { DocumentsView } from './DocumentsView';

vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    documents: { list: 'documents.list', get: 'documents.get' },
    artifacts: { getVersions: 'artifacts.getVersions' },
  },
}));

// The split's primitives need a measured container jsdom cannot provide; the responsive
// layout is e2e's job, so here the panes render as plain stacked divs.
vi.mock('@/components/ui/resizable', () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => <div />,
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

function renderView() {
  return render(<DocumentsView chatroomId={CHATROOM_ID} />);
}

/** Both layout branches mount in jsdom (no container queries), so assertions target the split. */
function split() {
  return within(screen.getByTestId('documents-split'));
}

function rows() {
  return split().queryAllByTestId('documents-row');
}

function rowIds() {
  return rows().map((row) => row.getAttribute('data-document-id'));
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

describe('DocumentsView', () => {
  it('shows the skeleton and an unknown count until the list resolves', () => {
    listResult = undefined;
    renderView();

    expect(split().getByRole('status', { name: 'Loading documents' })).toBeInTheDocument();
    expect(screen.getByTestId('documents-view-count')).toHaveTextContent('Documents · …');
    expect(split().queryByText('No documents in this room yet')).not.toBeInTheDocument();
  });

  it('shows the empty state and the nothing-selected placeholder', () => {
    listResult = [];
    renderView();

    expect(screen.getByTestId('documents-view-count')).toHaveTextContent('Documents · 0');
    expect(split().getByText('No documents in this room yet')).toBeInTheDocument();
    expect(split().getByText('Published documents appear here, newest first.')).toBeInTheDocument();
    expect(rowIds()).toEqual([]);
    expect(screen.getByTestId('documents-detail-empty')).toHaveTextContent(
      'Select a document to read it here.'
    );
  });

  it('renders the rows in the order the backend returned them', () => {
    listResult = [
      entry({ id: 'newest-of-three', createdAt: 1_000 }),
      entry({ id: 'oldest-of-three', createdAt: 9_000 }),
      entry({ id: 'middle-of-three', createdAt: 5_000 }),
    ];
    renderView();

    expect(screen.getByTestId('documents-view-count')).toHaveTextContent('Documents · 3');
    // The backend order is the contract: a client sort would invert this fixture.
    expect(rowIds()).toEqual(['newest-of-three', 'oldest-of-three', 'middle-of-three']);
  });

  it('renders each row with its kind badge, label, role and version', () => {
    listResult = [
      entry({
        id: 'doc-1',
        kind: 'prd',
        ownerRole: 'product-manager',
        version: 2,
        description: 'Release notes',
      }),
    ];
    renderView();

    const row = within(rows()[0]!);
    expect(row.getByTestId('document-kind-badge')).toHaveTextContent('PRD');
    expect(row.getByTestId('documents-row-label')).toHaveTextContent('Release notes');
    expect(row.getByText('product-manager')).toBeInTheDocument();
    expect(row.getByText('v2')).toBeInTheDocument();
  });

  it('derives the row label from description, then filename stem, then the kind', () => {
    listResult = [
      entry({ id: 'a', kind: 'prd', filename: 'a.md', description: 'Release notes' }),
      entry({ id: 'b', kind: 'design', filename: 'path/to/handoff-notes.md' }),
      entry({ id: 'c', kind: 'ux-design' }),
    ];
    renderView();

    const labels = split()
      .getAllByTestId('documents-row-label')
      .map((node) => node.textContent);
    expect(labels).toEqual(['Release notes', 'handoff-notes', 'UX DESIGN']);
  });

  it('reads the selected document inline without pinning a version', async () => {
    listResult = [
      entry({
        id: 'doc-prd',
        kind: 'prd',
        ownerRole: 'product-manager',
        version: 2,
        description: 'Release notes',
      }),
    ];
    docResult = view({
      id: 'doc-prd',
      kind: 'prd',
      ownerRole: 'product-manager',
      version: 2,
      content: '# Release notes',
    });
    versionsResult = chain('doc-prd', [1, 2]);
    renderView();

    await userEvent.click(rows()[0]!);

    expect(rows()[0]).toHaveAttribute('aria-current', 'true');
    expect(rows()[0]).toHaveAttribute('data-selected', 'true');

    const detail = within(split().getByTestId('documents-detail'));
    expect(detail.getByTestId('documents-detail-title')).toHaveTextContent('Release notes');
    expect(detail.getByTestId('document-markdown')).toBeInTheDocument();
    expect(detail.getByTestId('document-citation')).toHaveTextContent('doc-prd@2');

    const reads = queryCalls.filter((call) => call.query === 'documents.get');
    expect(reads.length).toBeGreaterThan(0);
    for (const call of reads) {
      expect(call.args).toEqual({ chatroomId: CHATROOM_ID, documentId: 'doc-prd' });
    }
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('moves the selection with the arrow keys, Home and End', async () => {
    renderView();

    // ArrowDown is the primary key: focus and the selection move together, one row down.
    rows()[0]!.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(rows()[1]).toHaveFocus();
    expect(rows()[1]).toHaveAttribute('aria-current', 'true');
    expect(rows()[0]).not.toHaveAttribute('aria-current');

    rows()[2]!.focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(rows()[1]).toHaveAttribute('aria-current', 'true');

    await userEvent.keyboard('{Home}');
    expect(rows()[0]).toHaveAttribute('aria-current', 'true');

    await userEvent.keyboard('{End}');
    expect(rows()[3]).toHaveAttribute('aria-current', 'true');
  });

  it('keeps the open document in the reader when a newer version of it lands', async () => {
    listResult = [
      entry({
        id: 'doc-prd',
        groupId: 'group-prd',
        kind: 'prd',
        version: 2,
        createdAt: 4_000,
        description: 'Release notes',
      }),
      entry({ id: 'doc-note', groupId: 'group-note', createdAt: 2_000, description: 'Scratch' }),
    ];
    docResult = view({
      id: 'doc-prd',
      groupId: 'group-prd',
      kind: 'prd',
      version: 2,
      content: '# Release notes',
    });
    versionsResult = chain('doc-prd', [1, 2]);
    const { rerender } = renderView();
    await userEvent.click(rows()[0]!);
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');

    // `documents.revise`: the group keeps one latest row, so the id changes and nothing else.
    listResult = [
      entry({
        id: 'doc-prd-v3',
        groupId: 'group-prd',
        kind: 'prd',
        version: 3,
        createdAt: 5_000,
        description: 'Release notes',
      }),
      entry({ id: 'doc-note', groupId: 'group-note', createdAt: 2_000, description: 'Scratch' }),
    ];
    docResult = view({
      id: 'doc-prd-v3',
      groupId: 'group-prd',
      kind: 'prd',
      version: 3,
      content: '# Release notes v3',
    });
    versionsResult = chain('doc-prd-v3', [1, 2, 3]);
    rerender(<DocumentsView chatroomId={CHATROOM_ID} />);

    expect(split().queryByTestId('documents-detail-empty')).not.toBeInTheDocument();
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');
    expect(rows()[0]).toHaveAttribute('data-document-id', 'doc-prd-v3');
    expect(rows()[0]).toHaveAttribute('aria-current', 'true');
    expect(within(rows()[0]!).getByText('v3')).toBeInTheDocument();
    expect(split().getByTestId('documents-new-strip')).toHaveTextContent(
      '1 document updated since you last looked'
    );
    expect(
      within(split().getByTestId('documents-detail')).getByTestId('document-markdown')
    ).toHaveTextContent('Release notes v3');
  });

  it('dismisses the new-document strip without moving the list', async () => {
    const { rerender } = renderView();
    await userEvent.click(rows()[0]!);
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');

    listResult = [
      entry({ id: 'doc-new', description: 'Handoff notes C', createdAt: 5_000 }),
      ...ENTRIES,
    ];
    rerender(<DocumentsView chatroomId={CHATROOM_ID} />);
    const strip = split().getByTestId('documents-new-strip');
    const before = rowIds();
    expect(strip).toHaveTextContent('1 document updated since you last looked');

    await userEvent.click(within(strip).getByRole('button', { name: 'Dismiss' }));

    expect(split().queryByTestId('documents-new-strip')).not.toBeInTheDocument();
    expect(rowIds()).toEqual(before);
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');
  });

  it('resets every mounted list when Show newest runs', async () => {
    const { rerender } = renderView();
    listResult = [
      entry({ id: 'doc-new', description: 'Handoff notes C', createdAt: 5_000 }),
      ...ENTRIES,
    ];
    rerender(<DocumentsView chatroomId={CHATROOM_ID} />);

    const splitList = split().getByTestId('documents-list');
    const singleList = within(screen.getByTestId('documents-single')).getByTestId('documents-list');
    splitList.scrollTop = 200;
    singleList.scrollTop = 200;

    await userEvent.click(
      within(split().getByTestId('documents-new-strip')).getByRole('button', {
        name: 'Show newest',
      })
    );

    // Both branches mount under jsdom (no container queries), and each owns its own element.
    expect(splitList.scrollTop).toBe(0);
    expect(singleList.scrollTop).toBe(0);
  });

  it('reacts to a publish with a strip that keeps the selection', async () => {
    const { rerender } = renderView();
    await userEvent.click(rows()[0]!);
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');

    listResult = [
      entry({ id: 'doc-new', description: 'Handoff notes C', createdAt: 5_000 }),
      ...ENTRIES,
    ];
    rerender(<DocumentsView chatroomId={CHATROOM_ID} />);

    expect(split().getByTestId('documents-new-strip')).toHaveTextContent(
      '1 document updated since you last looked'
    );
    expect(screen.getByTestId('documents-view-count')).toHaveTextContent('Documents · 5');
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');

    await userEvent.click(
      within(split().getByTestId('documents-new-strip')).getByRole('button', {
        name: 'Show newest',
      })
    );

    expect(split().queryByTestId('documents-new-strip')).not.toBeInTheDocument();
    expect(split().getByTestId('documents-detail-title')).toHaveTextContent('Release notes');
  });

  it('keeps a capped list honest in the header and the footer', () => {
    listResult = Array.from({ length: 100 }, (_, index) =>
      entry({ id: `doc-${index}`, description: `Doc ${index}`, createdAt: 10_000 - index })
    );
    renderView();

    expect(screen.getByTestId('documents-view-count')).toHaveTextContent('Documents · 100+');
    expect(rows()).toHaveLength(100);
    expect(split().getByTestId('documents-capped-note')).toHaveTextContent(
      'Showing the 100 most recent documents.'
    );
  });

  it('shows an inline error with Retry and recovers', async () => {
    listResult = new Error('boom');
    renderView();

    expect(screen.getByTestId('documents-view-count')).toHaveTextContent('Documents · —');
    expect(screen.getByText('Documents could not be loaded.')).toBeInTheDocument();

    listResult = [entry({ id: 'a' }), entry({ id: 'b' })];
    await userEvent.click(screen.getByTestId('documents-retry'));

    expect(rowIds()).toEqual(['a', 'b']);
    expect(screen.queryByText('Documents could not be loaded.')).not.toBeInTheDocument();
  });
});
