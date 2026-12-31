import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FileContentViewer } from './FileContentViewer';
import { pendingOptimisticNewFilePaths } from '../hooks/pendingOptimisticNewFilePaths';
import {
  FILE_NOT_FOUND_PLACEHOLDER,
  FILE_READ_ERROR_PLACEHOLDER,
} from '../utils/fileContentSentinels';

const mockUseRequestWorkspaceFileContent = vi.fn();

vi.mock('../hooks/useRequestWorkspaceFileContent', () => ({
  useRequestWorkspaceFileContent: () => mockUseRequestWorkspaceFileContent(),
}));

vi.mock('../file-renderers', () => ({
  isMarkdownFile: () => false,
  isCsvFile: () => false,
  SyntaxHighlighter: ({
    code,
    wrapLines,
    className,
  }: {
    code: string;
    wrapLines?: boolean;
    className?: string;
  }) => (
    <pre
      data-testid="syntax-highlighter"
      data-wrap-lines={String(Boolean(wrapLines))}
      data-class-name={className ?? ''}
    >
      {code}
    </pre>
  ),
}));

vi.mock('../../components/FileSelector/binaryDetection', () => ({
  isBinaryFile: () => false,
  isBinaryFileContent: () => false,
}));

describe('FileContentViewer', () => {
  beforeEach(() => {
    pendingOptimisticNewFilePaths.clear();
    mockUseRequestWorkspaceFileContent.mockReturnValue({
      content: '',
      truncated: false,
    });
  });

  it('shows italic empty placeholder when file content is blank', () => {
    render(
      <FileContentViewer machineId="machine-1" workingDir="/workspace" filePath="notes.txt" />
    );

    const placeholder = screen.getByText('This file is empty.');
    expect(placeholder).toBeInTheDocument();
    expect(placeholder.tagName).toBe('P');
    expect(placeholder.className).toContain('italic');
    expect(screen.queryByTestId('syntax-highlighter')).not.toBeInTheDocument();
  });

  it('shows creating state instead of read error while optimistic create is pending', () => {
    pendingOptimisticNewFilePaths.add('notes.txt');
    mockUseRequestWorkspaceFileContent.mockReturnValue({
      content: FILE_READ_ERROR_PLACEHOLDER,
      encoding: 'utf8',
      truncated: false,
      fetchedAt: Date.now(),
    });

    render(
      <FileContentViewer machineId="machine-1" workingDir="/workspace" filePath="notes.txt" />
    );

    expect(screen.getByText('Creating file…')).toBeInTheDocument();
    expect(screen.queryByText(FILE_READ_ERROR_PLACEHOLDER)).not.toBeInTheDocument();
  });

  it('shows file not found without rendering the sentinel', () => {
    mockUseRequestWorkspaceFileContent.mockReturnValue({
      content: FILE_NOT_FOUND_PLACEHOLDER,
      encoding: 'utf8',
      truncated: false,
      fetchedAt: Date.now(),
    });
    render(<FileContentViewer machineId="machine-1" workingDir="/workspace" filePath="test.md" />);
    expect(screen.getByText('File not found')).toBeInTheDocument();
    expect(screen.getByText('test.md')).toBeInTheDocument();
    expect(screen.queryByText(FILE_NOT_FOUND_PLACEHOLDER)).not.toBeInTheDocument();
    expect(screen.queryByTestId('syntax-highlighter')).not.toBeInTheDocument();
  });

  it('renders file content with wrapping enabled and no horizontal scroll classes', () => {
    mockUseRequestWorkspaceFileContent.mockReturnValue({
      content: 'const longLine = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";',
      truncated: false,
    });

    render(
      <FileContentViewer machineId="machine-1" workingDir="/workspace" filePath="index.html" />
    );

    const highlighter = screen.getByTestId('syntax-highlighter');
    expect(highlighter).toHaveAttribute('data-wrap-lines', 'true');
    const className = highlighter.getAttribute('data-class-name') ?? '';
    expect(className).not.toContain('whitespace-pre');
    expect(className).not.toContain('overflow-x-auto');
  });

  it('shows creating while optimistic file has not-found content', () => {
    pendingOptimisticNewFilePaths.add('test.md');
    mockUseRequestWorkspaceFileContent.mockReturnValue({
      content: FILE_NOT_FOUND_PLACEHOLDER,
      encoding: 'utf8',
      truncated: false,
      fetchedAt: Date.now(),
    });
    render(<FileContentViewer machineId="machine-1" workingDir="/workspace" filePath="test.md" />);
    expect(screen.getByText('Creating file…')).toBeInTheDocument();
    expect(screen.queryByText('File not found')).not.toBeInTheDocument();
  });
});
