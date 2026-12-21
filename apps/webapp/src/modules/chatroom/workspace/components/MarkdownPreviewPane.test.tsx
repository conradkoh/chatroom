import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MarkdownPreviewPane } from './MarkdownPreviewPane';

const mockRequestContent = vi.hoisted(() => vi.fn());

vi.mock('../hooks/useRequestWorkspaceFileContent', () => ({
  useRequestWorkspaceFileContent: (...args: unknown[]) => mockRequestContent(...args),
}));

describe('MarkdownPreviewPane', () => {
  it('renders one region named Markdown preview content when the file loads', () => {
    mockRequestContent.mockReturnValue({
      content: '# Guide\n\n[spec](https://example.com/spec.html)',
    });
    render(<MarkdownPreviewPane machineId="m-1" workingDir="/w" filePath="docs/guide.md" />);

    const region = screen.getByRole('region', { name: 'Markdown preview content' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('renders no body region while loading or after a failed load', () => {
    mockRequestContent.mockReturnValue(undefined);
    const loading = render(
      <MarkdownPreviewPane machineId="m-1" workingDir="/w" filePath="docs/guide.md" />
    );
    expect(screen.getByText('Loading preview…')).toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    loading.unmount();

    mockRequestContent.mockReturnValue(null);
    render(<MarkdownPreviewPane machineId="m-1" workingDir="/w" filePath="docs/guide.md" />);
    expect(screen.getByText('Failed to load preview.')).toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
});
