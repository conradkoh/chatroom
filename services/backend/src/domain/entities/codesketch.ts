import type { CodeSketchInvalidReason } from '@workspace/shared/domain/codesketch';
import { v } from 'convex/values';

import type { BackendErrorCode } from '../../../config/errorCodes';

// fallow-ignore-next-line unused-export
export const codeSketchFileValidator = v.object({ path: v.string(), content: v.string() });
export const codeSketchEntryValidator = v.union(
  v.object({ kind: v.literal('file'), path: v.string(), content: v.string() }),
  v.object({ kind: v.literal('folder'), path: v.string() })
);
export const codeSketchSnapshotValidator = v.object({
  name: v.string(),
  files: v.array(codeSketchFileValidator),
});

export function codeSketchErrorCodeFor(reason: CodeSketchInvalidReason): BackendErrorCode {
  if (reason === 'too_large') return 'CODESKETCH_TOO_LARGE';
  if (reason === 'too_many_entries') return 'CODESKETCH_TOO_MANY_ENTRIES';
  return 'CODESKETCH_INVALID';
}

export function codeSketchErrorMessageFor(reason: CodeSketchInvalidReason): string {
  if (reason === 'too_large')
    return 'The codesketch exceeds the maximum size of 131072 characters.';
  if (reason === 'too_many_entries') return 'A codesketch can hold at most 100 files and folders.';
  return 'The codesketch structure is invalid.';
}
