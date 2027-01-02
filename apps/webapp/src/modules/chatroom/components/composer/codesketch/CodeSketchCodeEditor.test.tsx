import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  CodeSketchCodeEditor,
  SYNC_HIGHLIGHT_MAX_CHARS,
  isWithinSyncHighlightLimit,
} from './CodeSketchCodeEditor';

const highlightMock = vi.fn<(code: string, path: string) => Promise<string>>();
const highlightSyncMock = vi.fn<(code: string, path: string) => string>();
let mockHighlighterStatus = 'ready';
let highlightDeferred: { promise: Promise<string>; resolve: (v: string) => void } | null = null;

vi.mock('@/modules/chatroom/workspace/file-renderers/useHighlighter', () => ({
  useHighlighter: () => ({
    status: mockHighlighterStatus,
    highlight: (code: string, path: string) => highlightMock(code, path),
    highlightSync: (code: string, path: string) => highlightSyncMock(code, path),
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
  mockHighlighterStatus = 'ready';
  highlightSyncMock.mockReset();
  highlightSyncMock.mockImplementation((code) => `<pre>${code}</pre>`);
  highlightMock.mockReset();
  highlightMock.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        highlightDeferred = { promise: Promise.resolve(''), resolve };
      })
  );
});

describe('CodeSketchCodeEditor typing visibility', () => {
  test('typed text stays visible while highlight is delayed (above sync threshold)', async () => {
    const initial = 'const a = 1;\n'.repeat(200);
    expect(initial.length).toBeGreaterThan(SYNC_HIGHLIGHT_MAX_CHARS);
    render(<Harness initial={initial} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    const typed = initial + 'b';
    fireEvent.change(textarea, { target: { value: typed } });
    expect(textarea.value).toBe(typed);
    expect(textarea.className).not.toContain('text-transparent');
    expect(textarea).not.toBeDisabled();
    expect(highlightSyncMock).not.toHaveBeenCalled();
    // Let the debounce fire; the highlight promise is still pending.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(highlightMock).toHaveBeenCalled();
    expect(textarea.className).not.toContain('text-transparent');
    // Once HTML for the current content arrives, the highlight layer shows.
    await act(async () => {
      highlightDeferred?.resolve('<pre>highlighted</pre>');
    });
    await waitFor(() => expect(textarea.className).toContain('text-transparent'));
  });

  test('small file gets fresh highlight in the same update as the keystroke', () => {
    render(<Harness initial="const a = 1;" />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    highlightSyncMock.mockClear();
    highlightMock.mockClear();
    fireEvent.change(textarea, { target: { value: 'const ab = 1;' } });
    // No debounce wait: the highlight layer already matches the new text.
    expect(highlightSyncMock).toHaveBeenCalledWith('const ab = 1;', 'main.ts');
    expect(highlightMock).not.toHaveBeenCalled();
    expect(textarea.className).toContain('text-transparent');
    expect(document.querySelector('pre')?.textContent).toBe('const ab = 1;');
  });

  test('sync size predicate includes the threshold and excludes one char above', () => {
    expect(SYNC_HIGHLIGHT_MAX_CHARS).toBe(2_000);
    expect(isWithinSyncHighlightLimit(1_999)).toBe(true);
    expect(isWithinSyncHighlightLimit(2_000)).toBe(true);
    expect(isWithinSyncHighlightLimit(2_001)).toBe(false);
  });

  test('just below the threshold paints sync highlight immediately', () => {
    render(<Harness initial={'a'.repeat(1_999)} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'a'.repeat(2_000) } });
    expect(textarea.className).toContain('text-transparent');
  });

  test('just above the threshold has no sync highlight and stays visible', () => {
    render(<Harness initial={'a'.repeat(2_000)} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    highlightSyncMock.mockClear();
    fireEvent.change(textarea, { target: { value: 'a'.repeat(2_001) } });
    expect(highlightSyncMock).not.toHaveBeenCalledWith('a'.repeat(2_001), 'main.ts');
    expect(textarea.className).not.toContain('text-transparent');
    expect(textarea.value).toBe('a'.repeat(2_001));
  });

  test('typed text stays visible in plain form while the highlighter loads', () => {
    mockHighlighterStatus = 'loading';
    render(<Harness initial="const a = 1;" />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'const ab = 1;' } });
    expect(textarea.value).toBe('const ab = 1;');
    expect(textarea.className).not.toContain('text-transparent');
    expect(highlightSyncMock).not.toHaveBeenCalledWith('const ab = 1;', 'main.ts');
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

describe('CodeSketchCodeEditor overlay font', () => {
  test('overlay pre and code carry the mono font classes', () => {
    render(<Harness initial="const a = 1;" />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    const overlay = document.querySelector('pre[aria-hidden="true"]') as HTMLElement;
    expect(overlay).toBeTruthy();
    expect(textarea.className.split(/\s+/)).toContain('font-mono');
    expect(overlay.className.split(/\s+/)).toContain('font-mono');
    expect(overlay.className.split(/\s+/)).toContain('[&_pre]:font-mono');
    expect(overlay.className.split(/\s+/)).toContain('[&_code]:font-mono');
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

describe('CodeSketchCodeEditor import suggestion gate', () => {
  function RecordingHarness({
    initial,
    onChange,
  }: {
    initial: string;
    onChange: (value: string) => void;
  }) {
    const [value, setValue] = useState(initial);
    return (
      <CodeSketchCodeEditor
        path="main.ts"
        value={value}
        sketchFilePaths={['main.ts', 'src/service.ts', 'src/session.ts']}
        onChange={(next) => {
          setValue(next);
          onChange(next);
        }}
      />
    );
  }

  function renderAt(initial: string, caret: number, path = 'main.ts') {
    render(<Harness initial={initial} path={path} />);
    const textarea = screen.getByLabelText(`Edit ${path}`) as HTMLTextAreaElement;
    setCaret(textarea, caret);
    fireEvent.select(textarea);
    return textarea;
  }

  test('an empty token keeps the popup closed', () => {
    renderAt("import { x } from ''", 19);
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
  });

  test('Enter in an empty token inserts a newline at the caret instead of accepting', () => {
    const textarea = renderAt("import { x } from ''", 19);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from '\n'");
    expect(textarea.selectionStart).toBe(20);
  });

  test('Tab in an empty token indents the line instead of accepting', () => {
    const textarea = renderAt("import { x } from ''", 19);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe("  import { x } from ''");
  });

  test('a Python import with an empty token keeps the popup closed', () => {
    renderAt('import ', 7, 'main.py');
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
  });

  test('Tab at the end of a finished import indents the line', () => {
    const textarea = renderAt("import { x } from './service'", 29);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe("  import { x } from './service'");
  });

  test('a matched token lists siblings with the first row active', () => {
    renderAt("import { x } from './';", 21);
    const popup = document.querySelector('[data-codesketch-suggestions]');
    expect(popup).not.toBeNull();
    const rows = document.querySelectorAll('[data-codesketch-suggestion]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toBe('src/service.ts');
    expect(rows[1]?.textContent).toBe('src/session.ts');
    expect(rows[0]?.getAttribute('aria-current')).toBe('true');
    expect(rows[1]?.getAttribute('aria-current')).toBeNull();
    expect(rows[0]?.className.split(/\s+/)).toContain('bg-chatroom-bg-hover');
    expect(rows[1]?.className.split(/\s+/)).not.toContain('bg-chatroom-bg-hover');
    const label = popup?.querySelector('span');
    expect(label?.textContent).toBe('Insert');
    for (const token of ['text-[10px]', 'font-bold', 'uppercase', 'tracking-wider', 'leading-4']) {
      expect(label?.className.split(/\s+/)).toContain(token);
    }
  });

  test('arrows wrap the active row without changing the text', () => {
    const textarea = renderAt("import { x } from './';", 21);
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    expect(
      document.querySelectorAll('[data-codesketch-suggestion]')[1]?.getAttribute('aria-current')
    ).toBe('true');
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    expect(
      document.querySelectorAll('[data-codesketch-suggestion]')[0]?.getAttribute('aria-current')
    ).toBe('true');
    expect(textarea.value).toBe("import { x } from './';");
  });

  test('Tab accepts the active row', () => {
    const textarea = renderAt("import { x } from './';", 21);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe("import { x } from 'src/service.ts';");
    expect(textarea.value).not.toContain('\t');
  });

  test('Shift+Tab does not accept and keeps the popup open', () => {
    const textarea = renderAt("import { x } from './';", 21);
    fireEvent.keyDown(textarea, { key: 'Tab', shiftKey: true });
    expect(textarea.value).toBe("import { x } from './';");
    expect(document.querySelector('[data-codesketch-suggestions]')).not.toBeNull();
  });

  test('Ctrl+Enter inserts a line while the popup is open', () => {
    const textarea = renderAt("import { x } from './';", 21);
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(textarea.value).toBe("import { x } from './';\n");
    expect(textarea.value).not.toContain('src/');
  });

  test('a token with no matches shows the no-match line', () => {
    renderAt("import { x } from './zz';", 23);
    const empty = document.querySelectorAll('[data-codesketch-suggestions-empty]');
    expect(empty).toHaveLength(1);
    expect(empty[0]?.textContent).toBe('No matching path');
    expect(document.querySelectorAll('[data-codesketch-suggestion]')).toHaveLength(0);
    expect(document.querySelector('[data-codesketch-suggestions]')?.textContent).not.toContain(
      'Insert'
    );
  });

  test('Enter in the no-match state inserts a newline', () => {
    const textarea = renderAt("import { x } from './zz';", 23);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from './zz\n';");
    expect(textarea.selectionStart).toBe(24);
  });

  test('Tab in the no-match state indents the line', () => {
    const textarea = renderAt("import { x } from './zz';", 23);
    fireEvent.keyDown(textarea, { key: 'Tab' });
    expect(textarea.value).toBe("  import { x } from './zz';");
  });

  test('ArrowDown in the no-match state is not cancelled', () => {
    const textarea = renderAt("import { x } from './zz';", 23);
    expect(fireEvent.keyDown(textarea, { key: 'ArrowDown' })).toBe(true);
  });

  test('Escape dismisses the popup and changes no text', () => {
    const textarea = renderAt("import { x } from './';", 21);
    expect(document.querySelector('[data-codesketch-suggestions]')).not.toBeNull();
    expect(fireEvent.keyDown(textarea, { key: 'Escape' })).toBe(false);
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
    expect(textarea.value).toBe("import { x } from './';");
  });

  test('a caret move after Escape reopens the popup', () => {
    const textarea = renderAt("import { x } from './';", 21);
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
    setCaret(textarea, 20);
    fireEvent.select(textarea);
    expect(document.querySelectorAll('[data-codesketch-suggestion]')).toHaveLength(2);
  });

  test('Escape stops at the popup and a second Escape reaches the parent', () => {
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <Harness initial="import { x } from './';" />
      </div>
    );
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 21);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(onKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  test('Enter accepts the active row and places the caret after the closing quote', () => {
    const textarea = renderAt("import { x } from './se';", 21);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from 'src/service.ts';");
    expect(textarea.selectionStart).toBe(34);
    expect(textarea.selectionEnd).toBe(34);
  });

  test('Enter after an accept inserts a newline', () => {
    const textarea = renderAt("import { x } from './se';", 21);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from 'src/service.ts'\n;");
  });

  test('accepting in an unterminated import suppresses the popup', () => {
    const textarea = renderAt("import { x } from './se", 22);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from 'src/service.ts");
    expect(textarea.selectionStart).toBe(33);
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
  });

  test('a select event at the restored caret after accept keeps the popup closed', () => {
    const textarea = renderAt("import { x } from './se", 22);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from 'src/service.ts");
    expect(textarea.selectionStart).toBe(33);
    // Browsers fire `selectionchange` for the programmatic caret restore;
    // React reports that event through the textarea's onSelect handler.
    fireEvent.select(textarea);
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
  });

  test('a select after an accept reopens the popup with the filtered rows', async () => {
    const textarea = renderAt("import { x } from './se", 22);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.selectionStart).toBe(33);
    // Let jsdom report the post-accept selection so React tracks the move.
    await flushFrames();
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
    setCaret(textarea, 22);
    fireEvent.select(textarea);
    const rows = document.querySelectorAll('[data-codesketch-suggestion]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toBe('src/service.ts');
    expect(rows[1]?.textContent).toBe('src/session.ts');
  });

  test('accepting a path equal to the token writes nothing and moves the caret', () => {
    const onChange = vi.fn();
    render(<RecordingHarness initial="import { x } from 'src/service.ts';" onChange={onChange} />);
    const textarea = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    setCaret(textarea, 33);
    fireEvent.select(textarea);
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe("import { x } from 'src/service.ts';");
    expect(textarea.selectionStart).toBe(34);
    expect(onChange).not.toHaveBeenCalled();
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
