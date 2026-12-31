import { renderHook, waitFor } from '@testing-library/react';
import { createHighlighter } from 'shiki';
import { describe, expect, it } from 'vitest';

import { MAX_FILE_SIZE } from './language-detection';
import { useHighlighter } from './useHighlighter';

describe('useHighlighter shiki options', () => {
  it('emits light-dark() token colors for dual-theme rendering', async () => {
    const hl = await createHighlighter({
      themes: ['github-light', 'github-dark'],
      langs: ['ts'],
    });

    const html = await hl.codeToHtml('const x = 1;', {
      lang: 'ts',
      themes: {
        light: 'github-light',
        dark: 'github-dark',
      },
      defaultColor: 'light-dark()',
      colorsRendering: 'none',
    });

    expect(html).toContain('light-dark(');
    expect(html).not.toContain('--shiki-dark:#E1E4E8');
    expect(html).not.toMatch(/color:#E1E4E8/i);
  });
});

describe('useHighlighter highlightSync', () => {
  it('returns null before the highlighter is ready', () => {
    const { result } = renderHook(() => useHighlighter());
    expect(result.current.highlightSync('const x = 1;', 'main.ts')).toBeNull();
  });

  it('renders HTML synchronously for a loaded eager language once ready', async () => {
    const { result } = renderHook(() => useHighlighter());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const html = result.current.highlightSync('const x = 1;', 'main.ts');
    expect(html).toContain('const');
    expect(html).toContain('light-dark(');
  });

  it('returns null for a language that is not loaded yet', async () => {
    const { result } = renderHook(() => useHighlighter());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.highlightSync('print(1)', 'main.py')).toBeNull();
  });

  it('returns null above the maximum file size', async () => {
    const { result } = renderHook(() => useHighlighter());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.highlightSync('a'.repeat(MAX_FILE_SIZE + 1), 'main.ts')).toBeNull();
  });
});
