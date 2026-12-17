/**
 * Browser local-storage persistence for one backlog item draft per chatroom.
 *
 * The namespace is separate from the message-composer `chatroom-draft:` keys so
 * the composer cleanup that keeps the newest 10 drafts cannot evict a backlog
 * draft. Every access tolerates a missing, corrupt, or full store: storage
 * failures leave the dialog usable and never throw.
 */

const BACKLOG_DRAFT_KEY_PREFIX = 'backlog-item-draft:';

interface StoredBacklogDraft {
  content: string;
  updatedAt: number;
}

/** Storage key for the draft of one chatroom: `backlog-item-draft:<chatroomId>`. */
export function backlogDraftKey(chatroomId: string): string {
  return `${BACKLOG_DRAFT_KEY_PREFIX}${chatroomId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Accepts only an object with string `content`; any other shape is no draft. */
function readStoredContent(value: unknown): string | null {
  const content = isRecord(value) ? value.content : null;
  return isNonBlankString(content) ? content : null;
}

/** Restored text, or null when absent, corrupt, or whitespace-only. Never throws. */
export function readBacklogDraft(chatroomId: string): string | null {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(backlogDraftKey(chatroomId));
    return raw === null ? null : readStoredContent(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Writes JSON `{ content, updatedAt }` for non-blank text; clears the key for blank text. Never throws. */
export function saveBacklogDraft(chatroomId: string, content: string): void {
  if (typeof window === 'undefined') return;

  if (!content.trim()) {
    clearBacklogDraft(chatroomId);
    return;
  }

  try {
    const draft: StoredBacklogDraft = { content, updatedAt: Date.now() };
    window.localStorage.setItem(backlogDraftKey(chatroomId), JSON.stringify(draft));
  } catch {
    // Quota and security errors must not break the dialog.
  }
}

/** Removes the stored draft for one chatroom. Never throws. */
export function clearBacklogDraft(chatroomId: string): void {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.removeItem(backlogDraftKey(chatroomId));
  } catch {
    // Quota and security errors must not break the dialog.
  }
}
