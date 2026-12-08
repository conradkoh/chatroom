import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentDownloadMenu, type DocumentDownloadMenuProps } from './DocumentDownloadMenu';
import { exportMarkdownAsDocx, exportMarkdownAsPdf, saveTextFile } from '../../lib/messageExport';

const mockUseIsDesktop = vi.fn(() => true);

vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => mockUseIsDesktop(),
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
  };
});

const PROPS: DocumentDownloadMenuProps = {
  documentId: 'a3',
  version: 2,
  kind: 'ux-design',
  label: 'UX design',
  content: '# Design v2',
  timestamp: 1_700_000_000_000,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A successful download must show no status or alert message at all. */
function expectNoStatusMessage() {
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
}

describe('DocumentDownloadMenu', () => {
  beforeEach(() => {
    mockUseIsDesktop.mockReturnValue(true);
    // The module mocks outlive a test, so clear their call history for a stable `calls[0]`.
    vi.mocked(saveTextFile).mockClear();
    vi.mocked(exportMarkdownAsDocx).mockClear();
    vi.mocked(exportMarkdownAsPdf).mockClear();
    vi.mocked(saveTextFile).mockResolvedValue('saved');
    vi.mocked(exportMarkdownAsDocx).mockResolvedValue('saved');
    vi.mocked(exportMarkdownAsPdf).mockResolvedValue('saved');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a trigger named Download document', () => {
    render(<DocumentDownloadMenu {...PROPS} />);

    const trigger = screen.getByTestId('document-download-trigger');
    expect(trigger).toHaveAttribute('title', 'Download document');
    expect(trigger).toHaveAttribute('aria-label', 'Download document');
  });

  it('offers the three formats in order', async () => {
    const user = userEvent.setup();
    render(<DocumentDownloadMenu {...PROPS} />);

    await user.click(screen.getByTestId('document-download-trigger'));

    expect(screen.getByText('Download as Markdown')).toBeInTheDocument();
    expect(screen.getByText('Download as DOCX')).toBeInTheDocument();
    expect(screen.getByText('Download as PDF')).toBeInTheDocument();
  });

  it('downloads the displayed version as Markdown with the citation front matter', async () => {
    const user = userEvent.setup();
    render(<DocumentDownloadMenu {...PROPS} />);

    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as Markdown'));

    await waitFor(() => expect(screen.queryByText('Download as Markdown')).not.toBeInTheDocument());

    expect(saveTextFile).toHaveBeenCalledTimes(1);
    const [name, body, mimeType, extensions] = vi.mocked(saveTextFile).mock.calls[0] as [
      string,
      string,
      string,
      string[],
    ];
    expect(name).toBe('chatroom-document-ux-design-v2.md');
    const lines = body.split('\n');
    expect(lines.slice(0, 5)).toEqual([
      '---',
      'document: a3@2',
      'kind: ux-design',
      'date: 2023-11-14T22:13:20.000Z',
      '---',
    ]);
    expect(body).toContain('# Design v2');
    expect(mimeType).toBe('text/markdown');
    expect(extensions).toEqual(['.md']);
    expectNoStatusMessage();
  });

  it('writes the `document` fallback kind when the version has no kind', async () => {
    const user = userEvent.setup();
    render(<DocumentDownloadMenu {...PROPS} kind={undefined} />);

    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as Markdown'));

    await waitFor(() => expect(screen.queryByText('Download as Markdown')).not.toBeInTheDocument());

    const [name, body] = vi.mocked(saveTextFile).mock.calls[0] as [
      string,
      string,
      string,
      string[],
    ];
    expect(name).toBe('chatroom-document-document-v2.md');
    expect(body.split('\n')[2]).toBe('kind: document');
    expectNoStatusMessage();
  });

  it('exports the displayed version as DOCX with its own suggested name', async () => {
    const user = userEvent.setup();
    render(<DocumentDownloadMenu {...PROPS} />);

    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as DOCX'));

    await waitFor(() => expect(screen.queryByText('Download as DOCX')).not.toBeInTheDocument());

    expect(exportMarkdownAsDocx).toHaveBeenCalledWith({
      markdown: '# Design v2',
      suggestedName: 'chatroom-document-ux-design-v2.docx',
      header: { label: 'UX design', timestamp: expect.any(String) },
    });
    expectNoStatusMessage();
  });

  it('exports the displayed version as PDF with its own suggested name', async () => {
    const user = userEvent.setup();
    render(<DocumentDownloadMenu {...PROPS} />);

    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as PDF'));

    await waitFor(() => expect(screen.queryByText('Download as PDF')).not.toBeInTheDocument());

    expect(exportMarkdownAsPdf).toHaveBeenCalledWith({
      markdown: '# Design v2',
      suggestedName: 'chatroom-document-ux-design-v2.pdf',
      header: { label: 'UX design', timestamp: expect.any(String) },
    });
    expectNoStatusMessage();
  });

  it('shows one inline alert that stays after the menu closes when the DOCX export fails', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('boom');
    vi.mocked(exportMarkdownAsDocx).mockRejectedValueOnce(error);

    render(<DocumentDownloadMenu {...PROPS} />);
    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as DOCX'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Failed to prepare DOCX');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('DOCX'), error);
    expect(screen.queryByText('Download as DOCX')).not.toBeInTheDocument();
  });

  it('clears the failure when the next download starts', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(exportMarkdownAsPdf).mockRejectedValueOnce(new Error('boom'));
    const pending = deferred<'saved'>();
    vi.mocked(exportMarkdownAsDocx).mockReturnValueOnce(pending.promise);

    render(<DocumentDownloadMenu {...PROPS} />);
    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as PDF'));
    await screen.findByRole('alert');

    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as DOCX'));

    expect(screen.queryByRole('alert')).toBeNull();
    pending.resolve('saved');
    await waitFor(() => expect(screen.queryByText('Preparing DOCX...')).not.toBeInTheDocument());
    expectNoStatusMessage();
  });

  it('closes the menu without a message and leaves rows enabled after the save is cancelled', async () => {
    const user = userEvent.setup();
    vi.mocked(exportMarkdownAsPdf).mockResolvedValueOnce('cancelled');

    render(<DocumentDownloadMenu {...PROPS} />);
    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as PDF'));

    await waitFor(() => expect(screen.queryByText('Download as PDF')).not.toBeInTheDocument());
    expectNoStatusMessage();

    await user.click(screen.getByTestId('document-download-trigger'));
    expect(screen.getByRole('option', { name: 'Download as PDF' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Download as DOCX' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'Download as Markdown' })).toBeEnabled();
  });

  it('shows a disabled busy row while the PDF export is pending', async () => {
    const user = userEvent.setup();
    const pending = deferred<'saved'>();
    vi.mocked(exportMarkdownAsPdf).mockReturnValueOnce(pending.promise);

    render(<DocumentDownloadMenu {...PROPS} />);
    await user.click(screen.getByTestId('document-download-trigger'));
    await user.click(screen.getByText('Download as PDF'));

    expect(screen.getByRole('option', { name: 'Preparing PDF...' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Download as DOCX' })).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Download as Markdown' })).toBeDisabled();
    expect(screen.queryByText('Preparing DOCX...')).not.toBeInTheDocument();

    pending.resolve('saved');
    await waitFor(() => expect(screen.queryByText('Preparing PDF...')).not.toBeInTheDocument());
  });
});
