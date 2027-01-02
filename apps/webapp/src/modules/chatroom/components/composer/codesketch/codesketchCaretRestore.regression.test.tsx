/**
 * Regression evidence for the codesketch editor bug report
 * "random characters keep appearing at the end of the line; the caret
 * does not align" (chatroom message jd75ktzyd38qkqrwj6zvyzzkxs8n9s7r).
 *
 * Every test below fails on the current implementation and states the
 * behaviour the user expects. Do not weaken these assertions.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';

import { CodeSketchCodeEditor } from './CodeSketchCodeEditor';
import { detectImportContext } from './codesketchImportPaths';

vi.mock('@/modules/chatroom/workspace/file-renderers/useHighlighter', () => ({
  useHighlighter: () => ({
    status: 'ready',
    highlight: async () => '<pre>async</pre>',
    highlightSync: (code: string) => `<pre>${code}</pre>`,
  }),
}));

function Harness({ initial, path = 'main.ts' }: { initial: string; path?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <CodeSketchCodeEditor
      path={path}
      value={value}
      sketchFilePaths={['main.ts', 'src/service.ts', 'src/session.ts']}
      onChange={setValue}
    />
  );
}

/** Let the deferred `requestAnimationFrame` caret restore settle. */
async function flushFrames() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
}

/**
 * Insert a character at the live DOM caret, as a browser does on a
 * keypress that the editor does not prevent.
 */
function typeAtLiveCaret(ta: HTMLTextAreaElement, char: string) {
  const at = ta.selectionStart;
  fireEvent.change(ta, {
    target: { value: ta.value.slice(0, at) + char + ta.value.slice(at) },
  });
}

describe('codesketch: stray characters at the end of an import line', () => {
  const importLine = "import { x } from './service'";

  test('a finished import line has no import context after the closing quote', () => {
    // Caret at the end of a finished import line: no open quote exists.
    expect(detectImportContext(importLine, importLine.length)).toBeNull();
  });

  test('no suggestion popup shows for a finished import line', () => {
    render(<Harness initial={importLine} />);
    const ta = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(importLine.length, importLine.length);
    fireEvent.select(ta);
    expect(document.querySelector('[data-codesketch-suggestions]')).toBeNull();
  });

  test('Enter at the end of a finished import line starts a new line', async () => {
    render(<Harness initial={importLine} />);
    const ta = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(importLine.length, importLine.length);
    fireEvent.select(ta);
    fireEvent.keyDown(ta, { key: 'Enter' });
    await flushFrames();
    expect(ta.value).toBe(`${importLine}\n`);
  });

  test('finishing an import with the auto-paired quote keeps Enter as a newline', async () => {
    render(<Harness initial="import { x } from " />);
    const ta = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    // Typing the opening quote auto-pairs it: `import { x } from ''`.
    fireEvent.keyDown(ta, { key: "'" });
    await flushFrames();
    expect(ta.value).toBe("import { x } from ''");
    // The user types the specifier inside the pair.
    fireEvent.change(ta, {
      target: { value: "import { x } from './service'", selectionStart: 28, selectionEnd: 28 },
    });
    ta.setSelectionRange(28, 28);
    // Typing the closing quote steps over the paired quote to the line end.
    fireEvent.keyDown(ta, { key: "'" });
    expect(ta.selectionStart).toBe(importLine.length);
    fireEvent.select(ta);
    // The user presses Enter to start the next statement.
    fireEvent.keyDown(ta, { key: 'Enter' });
    await flushFrames();
    expect(ta.value).toBe(`${importLine}\n`);
  });
});

describe('codesketch: caret restore after a programmatic edit', () => {
  test('auto-pair leaves the caret inside the pair before any frame runs', () => {
    render(<Harness initial="const a = " />);
    const ta = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    fireEvent.keyDown(ta, { key: '{' });
    expect(ta.value).toBe('const a = {}');
    // Expected: caret between the braces (11). Observed: 12, the line end.
    expect(ta.selectionStart).toBe(11);
  });

  test('a keystroke right after auto-pair stays inside the pair', async () => {
    render(<Harness initial="const a = " />);
    const ta = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    fireEvent.keyDown(ta, { key: '{' });
    // The user types the next character before the animation frame runs.
    typeAtLiveCaret(ta, 'x');
    await flushFrames();
    // Expected: `const a = {x}`. Observed: `const a = {}x`, caret at 11.
    expect(ta.value).toBe('const a = {x}');
  });

  test('a caret move after a keyboard edit is not overwritten by the frame', async () => {
    render(<Harness initial="const a = 1;" />);
    const ta = screen.getByLabelText('Edit main.ts') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(5, 5);
    fireEvent.keyDown(ta, { key: 'Tab' });
    expect(ta.value).toBe('  const a = 1;');
    // The user moves the caret before the animation frame runs.
    ta.setSelectionRange(0, 0);
    await flushFrames();
    expect(ta.selectionStart).toBe(0);
  });
});
