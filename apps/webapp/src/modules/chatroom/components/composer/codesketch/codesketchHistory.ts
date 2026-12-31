/**
 * Bounded undo history for the codesketch editor.
 *
 * `record` stores the snapshot taken before an edit. Consecutive edits
 * that carry the same non-null group coalesce into the snapshot already
 * stored, so a typing burst undoes as one step. A new edit clears the
 * redo stack. `undo` and `redo` return the snapshot to restore together
 * with the new history state.
 */

import type { TextSelection } from './codesketchEditing';

export type EditorSnapshot = { value: string; selection: TextSelection };

export type EditorHistory = {
  past: EditorSnapshot[];
  future: EditorSnapshot[];
  group: string | null;
};

const MAX_HISTORY_ENTRIES = 100;

export function createEditorHistory(): EditorHistory {
  return { past: [], future: [], group: null };
}

export function recordHistory(
  history: EditorHistory,
  snapshot: EditorSnapshot,
  group: string | null = null
): EditorHistory {
  if (group !== null && group === history.group && history.past.length > 0) {
    return history;
  }
  const past = [...history.past, snapshot].slice(-MAX_HISTORY_ENTRIES);
  return { past, future: [], group };
}

export function undoHistory(
  history: EditorHistory,
  current: EditorSnapshot
): { history: EditorHistory; snapshot: EditorSnapshot } | null {
  const previous = history.past[history.past.length - 1];
  if (!previous) return null;
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, current],
      group: null,
    },
    snapshot: previous,
  };
}

export function redoHistory(
  history: EditorHistory,
  current: EditorSnapshot
): { history: EditorHistory; snapshot: EditorSnapshot } | null {
  const next = history.future[history.future.length - 1];
  if (!next) return null;
  return {
    history: {
      past: [...history.past, current].slice(-MAX_HISTORY_ENTRIES),
      future: history.future.slice(0, -1),
      group: null,
    },
    snapshot: next,
  };
}
