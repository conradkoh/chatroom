import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CodeSketchCodeEditor } from './CodeSketchCodeEditor';

const highlightMock = vi.fn<(code: string, path: string) => Promise<string>>();
let highlightDeferred: { promise: Promise<string>; resolve: (v: string) => void } | null = null;

vi.mock('@/modules/chatroom/workspace/file-renderers/useHighlighter', () => ({
  useHighlighter: () => ({
    status: 'ready',
    highlight: (code: string, path: string) => highlightMock(code, path),
  }),
}));

function Harness({
  initial,
  path = 'main.ts',
  files = ['main.ts', 'src/service.ts', 'src/session.ts'],
}: {
  initial: string;
  path?: string;
  files?: readonly string[];
}) {
  const [value, setValue] = useState(initial);
  return (
    <CodeSketchCodeEditor path={path} value={value} sketchFilePaths={files} onChange={setValue} />
  );
}

function setCaret(textarea: HTMLTextAreaElement, caret: number) {
  textarea.focus();
  textarea.setSelectionRange(caret, caret);
}

beforeEach(() => {
  highlightMock.mockReset();
  highlightMock.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        highlightDeferred = { promise: Promise.resolve(''), resolve };
      })
  );
});

describe('CodeSketchCodeEditor typing visibility', () => {
  test('typed text stays visible while highlight is delayed', async () => {
    render(<Harness initial="const a = 1;" />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'const ab = 2;' } });
    expect(textarea.value).toBe('const ab = 2;');
    expect(textarea.className).not.toContain('text-transparent');
    expect(textarea).not.toBeDisabled();
    // Let the debounce fire; the highlight promise is still pending.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(highlightMock).toHaveBeenCalled();
    expect(textarea.className).not.toContain('text-transparent');
    // Once HTML for the current content arrives, the highlight layer shows.
    await act(async () => {
      highlightDeferred?.resolve('<pre>const ab = 2;</pre>');
    });
    await waitFor(() => expect(textarea.className).toContain('text-transparent'));
  });

  test('Enter after an open brace adds an indented line', () => {
    render(<Harness initial="function f() {" />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, textarea.value.length);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('function f() {\n  ');
  });

  test('Enter is ignored during IME composition', () => {
    render(<Harness initial="function f() {" />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, textarea.value.length);
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
    expect(textarea.value).toBe('function f() {');
  });
});

describe('CodeSketchCodeEditor inline suggestions', () => {
  const initial = "import { x } from './se';";

  test('suggestions render inline on desktop with a caret anchor', () => {
    render(<Harness initial={initial} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, initial.indexOf("'") + 3);
    fireEvent.select(textarea);
    const popup = document.querySelector('[data-codesketch-suggestions]');
    expect(popup).toBeTruthy();
    expect(popup?.className).toContain('lg:absolute');
    expect((popup as HTMLElement).style.left).not.toBe('');
    expect((popup as HTMLElement).style.top).not.toBe('');
    expect(screen.getByText('src/service.ts')).toBeTruthy();
  });

  test('ArrowDown then Enter accepts the active suggestion', () => {
    render(<Harness initial={initial} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, initial.indexOf("'") + 3);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toContain('src/session.ts');
  });

  test('Escape dismisses suggestions', () => {
    render(<Harness initial={initial} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, initial.indexOf("'") + 3);
    fireEvent.select(textarea);
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
  });
});
