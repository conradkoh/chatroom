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
  onFlushRequest,
}: {
  initial: string;
  path?: string;
  files?: readonly string[];
  onFlushRequest?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <CodeSketchCodeEditor
      path={path}
      value={value}
      sketchFilePaths={files}
      onChange={setValue}
      onFlushRequest={onFlushRequest}
    />
  );
}

function setCaret(textarea: HTMLTextAreaElement, caret: number) {
  textarea.focus();
  textarea.setSelectionRange(caret, caret);
}

function setSelection(textarea: HTMLTextAreaElement, start: number, end: number) {
  textarea.focus();
  textarea.setSelectionRange(start, end);
}

/** Let requestAnimationFrame selection restoration settle in jsdom. */
async function flushFrames() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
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

describe('CodeSketchCodeEditor keyboard editing', () => {
  test('Tab indents the cursor line and keeps focus in the editor', async () => {
    render(<Harness initial={'const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe('  const a = 1;');
    await flushFrames();
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(7);
  });

  test('Shift+Tab dedents the selected lines', () => {
    render(<Harness initial={'  const a = 1;\n  const b = 2;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setSelection(textarea, 0, textarea.value.length);
    fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
    expect(textarea.value).toBe('const a = 1;\nconst b = 2;');
  });

  test('Tab accepts an open import suggestion instead of indenting', () => {
    const initial = "import { x } from './se';";
    render(<Harness initial={initial} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, initial.indexOf("'") + 3);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toContain('src/service.ts');
    expect(textarea.value).not.toContain('\t');
  });

  test('Ctrl+D and Cmd+D duplicate the current line below', () => {
    render(<Harness initial={'const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'd', ctrlKey: true });
    expect(textarea.value).toBe('const a = 1;\nconst a = 1;');
    fireEvent.keyDown(textarea, { key: 'd', metaKey: true });
    expect(textarea.value).toBe('const a = 1;\nconst a = 1;\nconst a = 1;');
  });

  test('Alt+ArrowDown moves the current line down', () => {
    render(<Harness initial={'const a = 1;\nconst b = 2;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'ArrowDown', altKey: true });
    expect(textarea.value).toBe('const b = 2;\nconst a = 1;');
  });

  test('Ctrl+Shift+K deletes the current line', () => {
    render(<Harness initial={'const a = 1;\nconst b = 2;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 20);
    fireEvent.keyDown(textarea, { key: 'K', ctrlKey: true, shiftKey: true });
    expect(textarea.value).toBe('const a = 1;');
  });

  test('Ctrl+Enter inserts a line below and Ctrl+Shift+Enter above', () => {
    render(<Harness initial={'const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(textarea.value).toBe('const a = 1;\n');
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(textarea.value).toBe('\nconst a = 1;\n');
  });

  test('Ctrl+/ toggles a line comment and toggling again restores it', () => {
    render(<Harness initial={'const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: '/', ctrlKey: true });
    expect(textarea.value).toBe('// const a = 1;');
    setCaret(textarea, 8);
    fireEvent.keyDown(textarea, { key: '/', ctrlKey: true });
    expect(textarea.value).toBe('const a = 1;');
  });

  test('Home goes to the first non-whitespace character, then to column 0', () => {
    render(<Harness initial={'  const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 8);
    fireEvent.keyDown(textarea, { key: 'Home' });
    expect(textarea.selectionStart).toBe(2);
    fireEvent.keyDown(textarea, { key: 'Home' });
    expect(textarea.selectionStart).toBe(0);
  });

  test('Ctrl+S and Cmd+S flush the draft save', () => {
    const onFlushRequest = vi.fn();
    render(<Harness initial={'const a = 1;'} onFlushRequest={onFlushRequest} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    fireEvent.keyDown(textarea, { key: 's', ctrlKey: true });
    fireEvent.keyDown(textarea, { key: 's', metaKey: true });
    expect(onFlushRequest).toHaveBeenCalledTimes(2);
  });
});

describe('CodeSketchCodeEditor auto-close', () => {
  test('typing { inserts {} and typing } steps over it', async () => {
    render(<Harness initial={'const a = '} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, textarea.value.length);
    fireEvent.keyDown(textarea, { key: '{' });
    expect(textarea.value).toBe('const a = {}');
    await flushFrames();
    expect(textarea.selectionStart).toBe(11);
    fireEvent.keyDown(textarea, { key: '}' });
    expect(textarea.value).toBe('const a = {}');
    expect(textarea.selectionStart).toBe(12);
  });

  test('Backspace inside an empty pair removes both characters', () => {
    render(<Harness initial={'f({})'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 3);
    fireEvent.keyDown(textarea, { key: 'Backspace' });
    expect(textarea.value).toBe('f()');
  });

  test('typing an opener around a selection wraps the selection', async () => {
    render(<Harness initial={'abc'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setSelection(textarea, 0, 3);
    fireEvent.keyDown(textarea, { key: '(' });
    expect(textarea.value).toBe('(abc)');
    await flushFrames();
    expect(textarea.selectionStart).toBe(1);
    expect(textarea.selectionEnd).toBe(4);
  });

  test('auto-close is skipped during IME composition', () => {
    render(<Harness initial={'abc'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 3);
    fireEvent.keyDown(textarea, { key: '{', isComposing: true });
    expect(textarea.value).toBe('abc');
  });
});

describe('CodeSketchCodeEditor undo and redo', () => {
  test('Ctrl+Z undoes an indent and Ctrl+Shift+Z redoes it', async () => {
    render(<Harness initial={'const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    await flushFrames();
    expect(textarea.value).toBe('  const a = 1;');
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    expect(textarea.value).toBe('const a = 1;');
    await flushFrames();
    expect(textarea.selectionStart).toBe(5);
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(textarea.value).toBe('  const a = 1;');
    await flushFrames();
    expect(textarea.selectionStart).toBe(7);
  });

  test('Cmd+Z undoes on macOS and Ctrl+Y redoes', async () => {
    render(<Harness initial={'const a = 1;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    await flushFrames();
    fireEvent.keyDown(textarea, { key: 'z', metaKey: true });
    expect(textarea.value).toBe('const a = 1;');
    fireEvent.keyDown(textarea, { key: 'y', ctrlKey: true });
    expect(textarea.value).toBe('  const a = 1;');
  });

  test('a typing burst undoes as one grouped step', async () => {
    render(<Harness initial={''} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'a' } });
    fireEvent.change(textarea, { target: { value: 'ab' } });
    fireEvent.change(textarea, { target: { value: 'abc' } });
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    expect(textarea.value).toBe('');
    await flushFrames();
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(textarea.value).toBe('abc');
  });

  test('undo after accepting a suggestion restores the typed token', async () => {
    const initial = "import { x } from './se';";
    render(<Harness initial={initial} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, initial.indexOf("'") + 3);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toContain('src/service.ts');
    await flushFrames();
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    expect(textarea.value).toBe(initial);
  });

  test('undo after moving a line and after an auto-closed pair restores the prior text', async () => {
    render(<Harness initial={'const a = 1;\nconst b = 2;'} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 5);
    fireEvent.keyDown(textarea, { key: 'ArrowDown', altKey: true });
    expect(textarea.value).toBe('const b = 2;\nconst a = 1;');
    await flushFrames();
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    expect(textarea.value).toBe('const a = 1;\nconst b = 2;');

    setCaret(textarea, textarea.value.length);
    fireEvent.keyDown(textarea, { key: '{' });
    expect(textarea.value).toBe('const a = 1;\nconst b = 2;{}');
    await flushFrames();
    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    expect(textarea.value).toBe('const a = 1;\nconst b = 2;');
  });
});
