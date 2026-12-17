import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useMarkdownEditor } from './useMarkdownEditor';

const mockSetContent = vi.fn();
let captured: Record<string, unknown> | undefined;
let mockGetMarkdown = vi.fn(() => '');

vi.mock('@tiptap/react', () => ({
  useEditor: (options: Record<string, unknown>) => {
    captured = options;
    return {
      isDestroyed: false,
      commands: { setContent: mockSetContent, insertContent: vi.fn(), focus: vi.fn() },
      getMarkdown: mockGetMarkdown,
      chain: () => ({ setTextSelection: () => ({ focus: () => ({ run: vi.fn() }) }) }),
      view: { posAtCoords: () => null },
    };
  },
}));

describe('useMarkdownEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    captured = undefined;
    mockGetMarkdown = vi.fn(() => '');
  });

  it('initializes editor with normalized markdown', () => {
    renderHook(() => useMarkdownEditor({ content: '<p>Legacy</p>', onUpdate: vi.fn() }));
    expect(captured?.content).toBe('Legacy');
  });

  it('calls onUpdate when legacy external content is synced', async () => {
    mockGetMarkdown = vi.fn(() => 'Current');
    const onUpdate = vi.fn();
    renderHook(() => useMarkdownEditor({ content: '<p>Legacy</p>', onUpdate }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith('Legacy'));
  });

  it('syncs external content changes', async () => {
    mockGetMarkdown = vi.fn(() => 'Old');
    const { rerender } = renderHook(
      ({ content }) => useMarkdownEditor({ content, onUpdate: vi.fn() }),
      { initialProps: { content: 'Old' } }
    );
    mockGetMarkdown = vi.fn(() => 'Old');
    rerender({ content: '<p>New</p>' });
    await waitFor(() => expect(mockSetContent).toHaveBeenCalledWith('New', expect.anything()));
  });

  it('uses a custom normalizer at initialization', () => {
    const normalizeContent = vi.fn((input: string) => input.toUpperCase());
    renderHook(() => useMarkdownEditor({ content: 'hello', onUpdate: vi.fn(), normalizeContent }));
    expect(normalizeContent).toHaveBeenCalledWith('hello');
    expect(captured?.content).toBe('HELLO');
  });

  it.each<[boolean | 'end' | undefined, boolean | 'end']>([
    ['end', 'end'],
    [true, true],
    [false, false],
    [undefined, false],
  ])('maps autoFocus %s to TipTap autofocus %s', (autoFocus, expected) => {
    renderHook(() => useMarkdownEditor({ content: 'hello', onUpdate: vi.fn(), autoFocus }));
    expect(captured?.autofocus).toBe(expected);
  });

  it('disables autofocus when a click point places the caret', () => {
    renderHook(() =>
      useMarkdownEditor({
        content: 'hello',
        onUpdate: vi.fn(),
        autoFocus: 'end',
        initialClickCoords: { left: 10, top: 20 },
      })
    );
    expect(captured?.autofocus).toBe(false);
  });
});
