import { describe, expect, test } from 'vitest';

import {
  createEditorHistory,
  recordHistory,
  redoHistory,
  undoHistory,
  type EditorSnapshot,
} from './codesketchHistory';

function snap(value: string, caret = 0): EditorSnapshot {
  return { value, selection: { start: caret, end: caret } };
}

describe('codesketchHistory', () => {
  test('undo restores the recorded snapshot and redo reapplies the edit', () => {
    let history = recordHistory(createEditorHistory(), snap('a', 1));
    const undone = undoHistory(history, snap('ab', 2));
    expect(undone?.snapshot).toEqual(snap('a', 1));
    history = undone?.history ?? history;
    const redone = redoHistory(history, snap('a', 1));
    expect(redone?.snapshot).toEqual(snap('ab', 2));
  });

  test('undo and redo with nothing recorded do not apply', () => {
    const history = createEditorHistory();
    expect(undoHistory(history, snap('a'))).toBeNull();
    expect(redoHistory(history, snap('a'))).toBeNull();
  });

  test('consecutive edits in one group coalesce into a single undo step', () => {
    let history = recordHistory(createEditorHistory(), snap('', 0), 'typing-insert');
    history = recordHistory(history, snap('a', 1), 'typing-insert');
    history = recordHistory(history, snap('ab', 2), 'typing-insert');
    expect(history.past).toHaveLength(1);
    expect(undoHistory(history, snap('abc', 3))?.snapshot).toEqual(snap('', 0));
  });

  test('a different group starts a new undo step', () => {
    let history = recordHistory(createEditorHistory(), snap('', 0), 'typing-insert');
    history = recordHistory(history, snap('a', 1), 'typing-delete');
    expect(history.past).toHaveLength(2);
    expect(undoHistory(history, snap('', 0))?.snapshot).toEqual(snap('a', 1));
  });

  test('a new edit after undo clears the redo stack', () => {
    let history = recordHistory(createEditorHistory(), snap('a', 1));
    history = undoHistory(history, snap('ab', 2))?.history ?? history;
    history = recordHistory(history, snap('a', 1));
    expect(history.future).toEqual([]);
    expect(redoHistory(history, snap('ax', 2))).toBeNull();
  });

  test('history is bounded and drops the oldest snapshots', () => {
    let history = createEditorHistory();
    for (let i = 0; i < 105; i += 1) {
      history = recordHistory(history, snap(`v${i}`));
    }
    expect(history.past).toHaveLength(100);
    expect(history.past[0]).toEqual(snap('v5'));
    expect(history.past[99]).toEqual(snap('v104'));
  });
});
