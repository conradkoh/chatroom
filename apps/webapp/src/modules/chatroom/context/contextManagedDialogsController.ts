/** Module-level store for switcher/file-selector/new-ephemeral-chatroom open state — avoids ChatroomDashboard context rerender. */

import type { ContextManagedDialog } from './CommandDialogContext';

type Listener = () => void;

let activeDialog: ContextManagedDialog | null = null;
let closeBlocked = false;
const listeners = new Set<Listener>();

function notify() {
  listeners.forEach((l) => l());
}

export function getActiveContextManagedDialog(): ContextManagedDialog | null {
  return activeDialog;
}

export function subscribeActiveContextManagedDialog(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getFileSelectorOpen(): boolean {
  return activeDialog === 'file-selector';
}

export function getChatroomSwitcherOpen(): boolean {
  return activeDialog === 'switcher';
}

export function getNewEphemeralChatroomOpen(): boolean {
  return activeDialog === 'new-ephemeral-chatroom';
}

/** Set active dialog (null closes). No-op if unchanged. */
// fallow-ignore-next-line unused-export
export function setActiveContextManagedDialog(dialog: ContextManagedDialog | null): void {
  if (activeDialog === dialog) return;
  activeDialog = dialog;
  notify();
}

/** While blocked, no command surface may close or replace the active dialog. */
export function setContextManagedDialogCloseBlocked(blocked: boolean): void {
  if (closeBlocked === blocked) return;
  closeBlocked = blocked;
}

export function isContextManagedDialogCloseBlocked(): boolean {
  return closeBlocked;
}

export function openContextManagedDialog(dialog: ContextManagedDialog): void {
  if (closeBlocked) return;
  setActiveContextManagedDialog(dialog);
}

export function closeContextManagedDialog(): void {
  if (closeBlocked) return;
  setActiveContextManagedDialog(null);
}

/** Reset on route change. */
export function resetContextManagedDialogs(): void {
  closeBlocked = false;
  if (activeDialog === null) return;
  activeDialog = null;
  notify();
}

/** Test helper */
// fallow-ignore-next-line unused-export
export function resetContextManagedDialogsForTests(): void {
  activeDialog = null;
  closeBlocked = false;
  listeners.clear();
}
