import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { describe, expect, it, vi } from 'vitest';

import type { DocumentVersionEntry, DocumentViewEntry } from './documentPresentation';
import { HandoffDocumentChips } from './HandoffDocumentChips';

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

const DOC_A = 'jx7abc123def456ghi789jkl0';
const DOC_B = 'kq8def456ghi789jkl012mno1';

const CONTENT = [
  '## Summary',
  'Two documents matter here.',
  '',
  '## Document ids',
  `- \`${DOC_A}@2\` — \`ux-design\` — Design for the entry point`,
  `- \`${DOC_B}@4\` — prd — Requirements for the package`,
].join('\n');

const DOC: DocumentViewEntry = {
  id: 'a3',
  kind: 'ux-design',
  ownerRole: 'uiux-engineer',
  version: 3,
  createdAt: 3,
  content: '# Release notes v3\n\n## Requirements\n\n- Ship it.',
  groupId: 'group-1',
  latestVersion: 3,
  stale: false,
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
];

function mockQueries() {
  vi.mocked(useSessionQuery).mockImplementation(((query: unknown) => {
    if (query === 'documents.get') return DOC;
    if (query === 'artifacts.getVersions') return CHAIN;
    return undefined;
  }) as never);
}

function renderChips(content = CONTENT) {
  return render(<HandoffDocumentChips content={content} chatroomId="room-1" />);
}

describe('HandoffDocumentChips', () => {
  it('renders one chip per citation with the kind, label and version', () => {
    mockQueries();
    renderChips();

    const row = screen.getByTestId('handoff-document-chips');
    const chips = within(row).getAllByTestId('handoff-document-chip');
    expect(chips).toHaveLength(2);

    const [first, second] = chips as HTMLElement[];
    expect(first).toHaveTextContent('UX DESIGN');
    expect(first).toHaveTextContent('Design for the entry point');
    expect(first).toHaveTextContent('v2');
    expect(second).toHaveTextContent('PRD');
    expect(second).toHaveTextContent('Requirements for the package');
    expect(second).toHaveTextContent('v4');
  });

  it('exposes the citation on the chip data attributes and accessible name', () => {
    mockQueries();
    renderChips();

    const chips = screen.getAllByTestId('handoff-document-chip');
    expect(chips[0]).toHaveAttribute('data-document-id', DOC_A);
    expect(chips[0]).toHaveAttribute('data-document-version', '2');
    expect(chips[0]).toHaveAttribute(
      'aria-label',
      'Preview document: Design for the entry point, version 2'
    );
    expect(chips[0]).toHaveAttribute('title', 'Design for the entry point');
    expect(chips[1]).toHaveAttribute('data-document-id', DOC_B);
    expect(chips[1]).toHaveAttribute('data-document-version', '4');
  });

  it('renders no element at all when the handoff has no citation list', () => {
    mockQueries();
    const { container } = renderChips('## Summary\nNo documents cited.');

    expect(screen.queryByTestId('handoff-document-chips')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it('renders no element when the citation list is the `None` placeholder', () => {
    mockQueries();
    const { container } = renderChips('## Documents\nNone — the user message is the source.');

    expect(screen.queryByTestId('handoff-document-chips')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });

  it('labels a citation that has a kind but no description with the kind label', () => {
    mockQueries();
    renderChips(['## Document ids', `- \`${DOC_A}@1\` — \`prd\``].join('\n'));

    const chip = screen.getByTestId('handoff-document-chip');
    expect(chip).toHaveAttribute('aria-label', 'Preview document: PRD, version 1');
    expect(chip).toHaveAttribute('title', 'PRD');
    expect(chip).toHaveTextContent('v1');
  });

  it('opens the viewer at the cited version when a chip is activated', async () => {
    mockQueries();
    renderChips();

    await userEvent.click(screen.getAllByTestId('handoff-document-chip')[0] as HTMLElement);

    expect(screen.getByTestId('document-viewer-title')).toHaveTextContent(
      'Design for the entry point'
    );
    expect(useSessionQuery).toHaveBeenCalledWith('documents.get', {
      chatroomId: 'room-1',
      documentId: DOC_A,
      expectVersion: 2,
    });
    // The viewer keeps its own staleness rule: the chip adds no second one.
    expect(screen.getByText('Newer version exists')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View version 2' })).toBeInTheDocument();
  });

  it('Escape closes the viewer and returns focus to the chip', async () => {
    mockQueries();
    renderChips();
    const chip = screen.getAllByTestId('handoff-document-chip')[0] as HTMLElement;

    await userEvent.click(chip);
    expect(screen.getByTestId('document-viewer-title')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByTestId('document-viewer-title')).not.toBeInTheDocument()
    );
    await waitFor(() => expect(chip).toHaveFocus());
  });

  it('opens a different target for each chip', async () => {
    mockQueries();
    renderChips();

    await userEvent.click(screen.getAllByTestId('handoff-document-chip')[0] as HTMLElement);
    expect(screen.getByTestId('document-viewer-title')).toHaveTextContent(
      'Design for the entry point'
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByTestId('document-viewer-title')).not.toBeInTheDocument()
    );

    await userEvent.click(screen.getAllByTestId('handoff-document-chip')[1] as HTMLElement);
    expect(screen.getByTestId('document-viewer-title')).toHaveTextContent(
      'Requirements for the package'
    );
    expect(useSessionQuery).toHaveBeenCalledWith('documents.get', {
      chatroomId: 'room-1',
      documentId: DOC_B,
      expectVersion: 4,
    });
  });
});
