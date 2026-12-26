/**
 * User-safe summary of a task-status sync failure.
 *
 * Convex stores the summary on the task row and shows it in the webapp, so
 * the text removes exact secrets and URLs and stays within a fixed length.
 * The full error stays in the daemon log.
 */

const URL_PATTERN = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi;

/** Fixed maximum length of the stored user-safe error summary. Mirrors the backend. */
export const TASK_SYNC_FAILURE_ERROR_MAX_LENGTH = 500;

/** Short, user-safe error summary: name, message, no URLs or secrets, capped length. */
export function summarizeSyncFailureError(error: unknown, secrets: readonly string[] = []): string {
  const raw =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'string'
        ? error
        : 'Unknown error';
  let text = raw;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    text = text.split(secret).join('[redacted]');
  }
  text = text.replace(URL_PATTERN, '[url]').replace(/\s+/g, ' ').trim();
  if (text.length === 0) return 'Unknown error';
  return text.length > TASK_SYNC_FAILURE_ERROR_MAX_LENGTH
    ? `${text.slice(0, TASK_SYNC_FAILURE_ERROR_MAX_LENGTH - 1)}…`
    : text;
}
