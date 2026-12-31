import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { detectLanguage } from './language-detection';
import { SyntaxHighlighter } from './SyntaxHighlighter';

const mockHighlight = vi.fn();

vi.mock('./useHighlighter', () => ({
  useHighlighter: () => ({
    status: 'ready',
    highlight: mockHighlight,
  }),
}));

vi.mock('./language-detection', () => ({
  detectLanguage: vi.fn(() => ({ lang: 'ts', isEager: true })),
  MAX_FILE_SIZE: 1_000_000,
}));

beforeEach(() => {
  vi.mocked(detectLanguage).mockReset();
  vi.mocked(detectLanguage).mockReturnValue({ lang: 'ts', isEager: true });
  mockHighlight.mockReset();
  mockHighlight.mockResolvedValue(
    '<pre class="shiki shiki-themes github-light github-dark"><code>highlighted</code></pre>'
  );
});

describe('SyntaxHighlighter', () => {
  it('renders dual-theme shiki output without binding to resolvedTheme', async () => {
    render(<SyntaxHighlighter code="const x = 1;" path="file.ts" />);

    await waitFor(() => {
      expect(mockHighlight).toHaveBeenCalledWith('const x = 1;', 'file.ts');
    });
  });

  it('applies transparent shiki background wrapper class', async () => {
    const { container } = render(<SyntaxHighlighter code="const x = 1;" path="file.ts" />);

    await waitFor(() => {
      const wrapper = container.firstElementChild;
      expect(wrapper?.className).toContain('[&_.shiki]:bg-transparent');
    });
  });

  it('does not wrap by default so inline code blocks keep horizontal scrolling', () => {
    vi.mocked(detectLanguage).mockReturnValue(null);
    const { container } = render(<SyntaxHighlighter code="const x = 1;" path="file.ts" />);

    expect(container.firstElementChild?.className).not.toContain('whitespace-pre-wrap');
  });

  it('wraps highlighted code and breaks long tokens when wrapLines is set', async () => {
    const { container } = render(
      <SyntaxHighlighter code="const x = 1;" path="file.ts" wrapLines />
    );

    await waitFor(() => {
      expect(container.firstElementChild?.className).toContain('whitespace-pre-wrap');
    });
    expect(container.firstElementChild?.className).toContain('[overflow-wrap:anywhere]');
    expect(container.firstElementChild?.className).toContain('[&>pre]:whitespace-pre-wrap');
    expect(container.firstElementChild?.className).toContain('[&>pre]:overflow-x-visible');
  });

  it('keeps line numbers beside the first row of each wrapped highlighted line', async () => {
    mockHighlight.mockResolvedValueOnce(
      '<pre class="shiki"><code>' +
        '<span class="line">alpha</span>\n' +
        '<span class="line"></span>\n' +
        '<span class="line">beta</span>' +
        '</code></pre>'
    );
    const { container } = render(
      <SyntaxHighlighter code={'alpha\n\nbeta'} path="file.ts" wrapLines lineNumbers />
    );

    await waitFor(() => {
      expect(container.firstElementChild?.className).toContain('[counter-reset:syntax-line]');
    });
    const wrapperClass = container.firstElementChild?.className ?? '';
    expect(wrapperClass).toContain('[&_.line]:block');
    expect(wrapperClass).toContain('[&_.line]:relative');
    expect(wrapperClass).toContain('[&_.line]:pl-[3.5rem]');
    expect(wrapperClass).toContain('[&_.line]:min-h-[1lh]');
    expect(wrapperClass).toContain('[&_.line::before]:[content:counter(syntax-line)]');
    expect(wrapperClass).toContain('[&_.line::before]:[counter-increment:syntax-line]');
    expect(container.querySelector('.sticky')).toBeNull();
    expect(container.querySelectorAll('.line')).toHaveLength(3);
  });

  it('wraps plain fallback lines with a gutter row per source line', () => {
    vi.mocked(detectLanguage).mockReturnValue(null);
    const { container } = render(
      <SyntaxHighlighter
        code={'alpha\n\nbeta-unbroken-token'}
        path="file.ts"
        wrapLines
        lineNumbers
      />
    );

    const pre = container.querySelector('pre');
    expect(pre?.className).toContain('whitespace-pre-wrap');
    expect(pre?.className).toContain('[overflow-wrap:anywhere]');
    const rows = container.querySelectorAll('pre code > span');
    expect(rows).toHaveLength(3);
    expect(rows[0].className).toContain('pl-[3.5rem]');
    expect(rows[0].textContent).toContain('1');
    expect(rows[1].textContent).toContain('2');
    expect(rows[2].textContent).toContain('3');
    expect(rows[2].textContent).toContain('beta-unbroken-token');
  });

  it('keeps gutter rows when highlighted output is the escaped-text fallback', async () => {
    // `useHighlighter` returns escaped code (no shiki `<pre>`, no `.line`)
    // for files it cannot highlight. Wrap mode must keep the per-line
    // gutter rows so numbers cannot drift from wrapped lines.
    mockHighlight.mockResolvedValueOnce('alpha\nbeta-unbroken-token');
    const { container } = render(
      <SyntaxHighlighter code={'alpha\nbeta-unbroken-token'} path="file.ts" wrapLines lineNumbers />
    );

    await waitFor(() => {
      expect(mockHighlight).toHaveBeenCalled();
    });
    await act(async () => {});

    expect(container.querySelector('.sticky')).toBeNull();
    const rows = container.querySelectorAll('pre code > span');
    expect(rows).toHaveLength(2);
    expect(rows[1].textContent).toContain('beta-unbroken-token');
  });

  it('keeps the separate number column for plain fallback without wrapLines', () => {
    vi.mocked(detectLanguage).mockReturnValue(null);
    const { container } = render(
      <SyntaxHighlighter code={'alpha\nbeta'} path="file.ts" lineNumbers />
    );

    expect(container.querySelector('.sticky')).not.toBeNull();
    expect(container.querySelectorAll('pre code > span')).toHaveLength(0);
  });
});
