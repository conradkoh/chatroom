/**
 * Shared error helpers for CLI commands.
 *
 * ConvexErrors carry structured data (code, message, fields) that is more helpful
 * than the generic "[Request ID: xxx] Server Error" .message property.
 * `getErrorMessage` lives in `error-message.ts` (pure) and is re-exported here.
 */

import { FILE_TREE_SYNC_DISABLED_CODE } from '@workspace/backend/convex/workspaceFileTree/access.js';
import { ConvexError, type Value } from 'convex/values';

import { getErrorMessage } from './error-message.js';

export { getErrorMessage };

/** Returns the object payload carried by a ConvexError, or undefined for non-ConvexError values and non-object data. */
export function getConvexErrorData<T extends object>(error: unknown): T | undefined {
  if (!(error instanceof ConvexError)) return undefined;
  const data = (error as ConvexError<Value>).data;
  return data !== null && typeof data === 'object' ? (data as T) : undefined;
}

/** Returns the structured application code carried by a ConvexError object. */
// fallow-ignore-next-line complexity
export function getConvexErrorCode(error: unknown): string | undefined {
  const code = getConvexErrorData<{ code?: unknown }>(error)?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Identifies the terminal backend response that disables local file-tree sync. */
export function isFileTreeSyncDisabledError(error: unknown): boolean {
  return getConvexErrorCode(error) === FILE_TREE_SYNC_DISABLED_CODE;
}
