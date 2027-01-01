import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConvexError } from 'convex/values';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DocumentVersionEntry, DocumentViewEntry } from './documentPresentation';
import { DocumentViewer, type DocumentViewerTarget } from './DocumentViewer';
import { saveTextFile } from '../../lib/messageExport';

vi.mock('convex-helpers/react/sessions', () => ({ useSessionQuery: vi.fn() }));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: { documents: { get: 'documents.get' }, artifacts: { getVersions: 'artifacts.getVersions' } },
}));

vi.mock('../../lib/messageExport', async () => {
  const formats = await vi.importActual('../../lib/messageExport/downloadFormats');
  const builder = await vi.importActual('../../lib/messageExport/buildDocumentMarkdownDownload');
  return {
    ...formats,
    ...builder,
    saveTextFile: vi.fn().mockResolvedValue('saved'),
    exportMarkdownAsDocx: vi.fn().mockResolvedValue('saved'),
    exportMarkdownAsPdf: vi.fn().mockResolvedValue('saved'),
    exportFileAsDocx: vi.fn().mockResolvedValue('saved'),
    exportFileAsPdf: vi.fn().mockResolvedValue('saved'),
  };
});

/**
 * The template source is the UI's only injected seam: everything below observes the
 * rendered viewer, so the real panel, tabs and markdown renderer run in every case.
 */
const templatePort = vi.hoisted(() => {
  const calls: string[] = [];
  let state: unknown = { status: 'loading' };
  const retry = vi.fn();
  return {
    calls,
    retry,
    setState(next: unknown) {
      state = next;
    },
    getState: () => state,
  };
});

vi.mock('../../hooks/useDocumentTemplate', () => ({
  useDocumentTemplate: (kind: string) => {
    templatePort.calls.push(kind);
    return { state: templatePort.getState(), retry: templatePort.retry };
  },
}));

const PRD_TEMPLATE = [
  '# PRD: <title>',
  '',
  '## Requirements',
  '',
  '### R1 — <requirement title>',
  '',
  '- <what the requirement asks for, in observable terms>',
  '',
  '## Out of scope',
  '',
  '- None observed.',
].join('\n');

const NOTE_TEMPLATE = ['Document kind: note', '', 'Owner roles: any agent role'].join('\n');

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
  templatePort.calls.length = 0;
  templatePort.retry.mockClear();
  templatePort.setState({ status: 'ready', kind: 'prd', shape: 'skeleton', text: PRD_TEMPLATE });
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  vi.mocked(saveTextFile).mockClear();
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

  it.each(['coordinator', 'planner', 'solo'])(
    'renders the %s entry-point author role with the coordination colour',
    (role) => {
      renderViewer({ ...TARGET, authorRole: role });

      const label = screen.getByText(role);
      expect(label).toHaveClass('text-chatroom-status-coordination');
      expect(label).not.toHaveClass('text-chatroom-status-info');
    }
  );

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

    expect(screen.getByRole('tab', { name: 'Template' })).toBeInTheDocument();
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
    expect(screen.getByRole('tab', { name: 'Template' })).toBeInTheDocument();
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
  it('shows both tabs only after the document resolves', () => {
    docResult = undefined;
    versionsResult = undefined;
    const { rerender } = renderViewer();

    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(templatePort.calls).toContain('');

    docResult = DOC;
    versionsResult = CHAIN;
    rerender(<DocumentViewer isOpen onClose={() => undefined} target={TARGET} />);

    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(screen.getByRole('tab', { name: 'Document' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Template' })).toBeInTheDocument();
  });

  it('selects the template for the kind documents.get resolved, not the entry-point hint', async () => {
    renderViewer({ ...TARGET, kind: 'design' });

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    expect(templatePort.calls.at(-1)).toBe('prd');
    expect(screen.getByTestId('document-template-markdown')).toHaveTextContent('PRD: <title>');
  });

  it('the Template tab shows the current skeleton with provenance', async () => {
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    const markdown = screen.getByTestId('document-template-markdown');
    expect(markdown).toHaveTextContent('PRD: <title>');
    expect(markdown).toHaveTextContent('R1 — <requirement title>');
    const provenance = screen.getByTestId('document-template-provenance');
    expect(provenance).toHaveTextContent('current prd template');
    expect(provenance).toHaveTextContent('was not recorded');
    expect(screen.queryByTestId('document-markdown')).toBeNull();
  });

  it('keeps the pinned version, citation and notice across views', async () => {
    renderViewer();

    await userEvent.click(screen.getByRole('button', { name: 'View version 1' }));
    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v1');

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a1@1');
    expect(screen.getByText('Viewing an older version')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));
    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v1');
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a1@1');
    expect(screen.getByText('Viewing an older version')).toBeInTheDocument();
  });

  it('a revision while the Template is selected updates the document, not the template', async () => {
    const { rerender } = renderViewer({ ...TARGET, expectVersion: 3 });
    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    const templateText = screen.getByTestId('document-template-markdown').textContent;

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

    expect(screen.getByRole('tab', { name: 'Template' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('document-template-markdown').textContent).toBe(templateText);

    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));
    expect(screen.getByTestId('document-markdown')).toHaveTextContent('Release notes v4');
  });

  it('guidance kinds render as valid content, not an error', async () => {
    templatePort.setState({
      status: 'ready',
      kind: 'note',
      shape: 'guidance',
      text: NOTE_TEMPLATE,
    });
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    expect(screen.getByTestId('document-template-markdown')).toHaveTextContent(
      'Owner roles: any agent role'
    );
    expect(screen.getByTestId('document-template-provenance')).toHaveTextContent(
      'has no prescribed body skeleton'
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('renders literal placeholders and fences with no copy or diagram control', async () => {
    const text = [
      '# <title>',
      '',
      '```markdown',
      '<plan title>',
      '```',
      '',
      '```mermaid',
      '<A>->><B>',
      '```',
    ].join('\n');
    templatePort.setState({ status: 'ready', kind: 'plan', shape: 'skeleton', text });
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    const panel = screen.getByTestId('document-template-panel');
    expect(panel).toHaveTextContent('<title>');
    expect(panel).toHaveTextContent('<plan title>');
    expect(panel).toHaveTextContent('<A>->><B>');
    expect(within(panel).queryByRole('button', { name: /copy/i })).toBeNull();
    expect(within(panel).queryByTestId('mermaid-inline-scroll')).toBeNull();
  });

  it('shows the loading skeleton only while the template loads', async () => {
    templatePort.setState({ status: 'loading' });
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    expect(screen.getByRole('status', { name: 'Loading template' })).toBeInTheDocument();
    expect(screen.queryByTestId('document-template-markdown')).toBeNull();
  });

  it('an unsupported kind explains itself and returns to the document with focus', async () => {
    templatePort.setState({ status: 'unsupported', kind: 'widget' });
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    expect(screen.getByText('No template for this kind')).toBeInTheDocument();
    expect(screen.queryByTestId('document-template-retry')).toBeNull();

    await userEvent.click(screen.getByText('Read the document'));

    expect(screen.getByTestId('document-markdown')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Document content' })).toHaveFocus();
    expect(screen.getByRole('tab', { name: 'Document' })).toHaveAttribute('aria-selected', 'true');
  });

  it('a failed template read retries in place without touching the pinned version', async () => {
    const { rerender } = renderViewer();
    await userEvent.click(screen.getByRole('button', { name: 'View version 1' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    templatePort.setState({ status: 'error', kind: 'prd' });
    rerender(<DocumentViewer isOpen onClose={() => undefined} target={TARGET} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Template could not be loaded');
    await userEvent.click(screen.getByTestId('document-template-retry'));
    expect(templatePort.retry).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a1@1');

    templatePort.setState({ status: 'ready', kind: 'prd', shape: 'skeleton', text: PRD_TEMPLATE });
    rerender(<DocumentViewer isOpen onClose={() => undefined} target={TARGET} />);
    expect(screen.getByTestId('document-template-markdown')).toHaveTextContent('PRD: <title>');
  });

  it('blank template text is unavailable, not guidance', async () => {
    templatePort.setState({ status: 'ready', kind: 'prd', shape: 'skeleton', text: '   ' });
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));

    expect(screen.getByText('Template unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('document-template-markdown')).toBeNull();
  });

  it('restores each view its own scroll offset', async () => {
    renderViewer();
    const scroller = document.querySelector('[data-slot="fixed-modal-body"]') as HTMLDivElement;
    scroller.scrollTop = 240;

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    expect(scroller.scrollTop).toBe(0);

    scroller.scrollTop = 80;
    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));
    expect(scroller.scrollTop).toBe(240);
  });

  it('activating the Document tab leaves focus on the tab', async () => {
    renderViewer();

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));

    expect(screen.getByRole('tab', { name: 'Document' })).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Document content' })).not.toHaveFocus();
  });

  it('moves between views with the keyboard and associates tab and panel', async () => {
    renderViewer();
    // Clicking the active tab is what puts roving focus on it; the dialog owns initial focus.
    await userEvent.click(screen.getByRole('tab', { name: 'Document' }));

    await userEvent.keyboard('{ArrowRight}');
    const templateTab = screen.getByRole('tab', { name: 'Template' });
    expect(templateTab).toHaveAttribute('aria-selected', 'true');
    expect(templateTab).toHaveFocus();

    const templatePanel = screen.getByRole('tabpanel');
    expect(templateTab.getAttribute('aria-controls')).toBe(templatePanel.id);
    expect(templatePanel.getAttribute('aria-labelledby')).toBe(templateTab.id);

    await userEvent.keyboard('{ArrowLeft}');
    const documentTab = screen.getByRole('tab', { name: 'Document' });
    expect(documentTab).toHaveAttribute('aria-selected', 'true');
    const documentPanel = screen.getByRole('tabpanel');
    expect(documentTab.getAttribute('aria-controls')).toBe(documentPanel.id);
    expect(documentPanel.getAttribute('aria-labelledby')).toBe(documentTab.id);
  });

  it('Escape still closes the viewer from the Template view', async () => {
    const onClose = vi.fn();
    render(<DocumentViewer isOpen onClose={onClose} target={TARGET} />);

    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('resets to the Document view for a different document', async () => {
    const { rerender } = renderViewer();
    await userEvent.click(screen.getByRole('tab', { name: 'Template' }));
    expect(screen.getByTestId('document-template-markdown')).toBeInTheDocument();

    rerender(
      <DocumentViewer
        isOpen
        onClose={() => undefined}
        target={{ ...TARGET, documentId: 'doc-2' }}
      />
    );

    expect(screen.getByRole('tab', { name: 'Document' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('document-template-markdown')).toBeNull();
  });

  it('shows the download trigger only after the document resolves, inside the sticky strip', () => {
    docResult = undefined;
    versionsResult = undefined;
    const loading = renderViewer();
    expect(screen.queryByTestId('document-download-trigger')).not.toBeInTheDocument();
    loading.unmount();

    docResult = new ConvexError({ code: 'DOCUMENT_NOT_FOUND', message: 'x' });
    const notFound = renderViewer();
    expect(screen.queryByTestId('document-download-trigger')).not.toBeInTheDocument();
    notFound.unmount();

    docResult = DOC;
    versionsResult = CHAIN;
    renderViewer();

    const trigger = screen.getByTestId('document-download-trigger');
    expect(trigger.closest('.sticky')).not.toBeNull();
  });

  it('downloads the version shown in the picker, not the latest', async () => {
    renderViewer();

    await userEvent.click(screen.getByTestId('document-version-trigger'));
    await userEvent.click(await screen.findByRole('option', { name: /^v1 / }));
    expect(screen.getByTestId('document-citation')).toHaveTextContent('a1@1');

    await userEvent.click(screen.getByTestId('document-download-trigger'));
    await userEvent.click(await screen.findByText('Download as Markdown'));

    await waitFor(() => expect(saveTextFile).toHaveBeenCalledTimes(1));
    const [name] = vi.mocked(saveTextFile).mock.calls[0] as [string, string, string, string[]];
    expect(name).toBe('chatroom-document-prd-v1.md');
  });
});
