/**
 * Pure helpers shared by the two folder-browse local actions
 * (`list-browse-directory.ts` and `search-browse-entries.ts`).
 */

import {
  FOLDER_BROWSE_MAX_ERROR_MESSAGE_LENGTH,
  FOLDER_BROWSE_MAX_NAME_LENGTH,
  hasFolderBrowseControlCharacter,
  type FolderBrowseErrorCode,
} from '@workspace/shared/domain/folder-browse';

export interface BrowseErrorResult {
  kind: 'error';
  code: FolderBrowseErrorCode;
  message: string;
  path: string;
}

interface ErrorLike {
  code?: string | undefined;
  message?: string | undefined;
}

/** The POSIX-style error code on a thrown filesystem error, when present. */
export function browseErrorCode(error: unknown): string | undefined {
  return (error as ErrorLike | null | undefined)?.code;
}

/** `message` cut to FOLDER_BROWSE_MAX_ERROR_MESSAGE_LENGTH. */
function browseErrorMessage(error: unknown): string {
  const message = (error as ErrorLike | null | undefined)?.message ?? String(error);
  return message.slice(0, FOLDER_BROWSE_MAX_ERROR_MESSAGE_LENGTH);
}

/** EACCES/EPERM are permission errors; every other failure is a read failure. */
export function toBrowseErrorResult(error: unknown, path: string): BrowseErrorResult {
  const code = browseErrorCode(error);
  const isPermission = code === 'EACCES' || code === 'EPERM';
  return {
    kind: 'error',
    code: isPermission ? 'PERMISSION_DENIED' : 'READ_FAILED',
    message: browseErrorMessage(error),
    path,
  };
}

export function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as { unref?: () => void }).unref?.();
}

export function isHiddenName(name: string): boolean {
  return name.startsWith('.');
}

/** True for names that cannot be returned: over-long, or containing `/` or a control character. */
export function isUnlistableName(name: string): boolean {
  return (
    name.length > FOLDER_BROWSE_MAX_NAME_LENGTH ||
    name.includes('/') ||
    hasFolderBrowseControlCharacter(name)
  );
}

/** Natural, case-insensitive name order with a codepoint tiebreak (the listing's order). */
export function compareBrowseNames(left: string, right: string): number {
  // The options belong in the third argument; `localeCompare(other, { ... })` treats them as a locale.
  const primary = left.localeCompare(right, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (primary !== 0) return primary;
  return left < right ? -1 : left > right ? 1 : 0;
}
