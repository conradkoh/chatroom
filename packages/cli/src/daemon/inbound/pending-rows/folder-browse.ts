/**
 * Pending folder-browse source — delivers pending browse rows to the injected handler.
 *
 * The pending-row query is the non-serial transport for interactive, many-short-request work:
 * it never touches the machine command inbox or its serial tail. Each accepted snapshot is
 * parsed and handed to the handler; a payload that is not an array keeps the previous snapshot.
 */

import { FOLDER_BROWSE_SEARCH_KINDS } from '@workspace/shared/domain/folder-browse';
import type { SessionId } from 'convex-helpers/server/sessions';
import { z } from 'zod';

import { api } from '../../../api.js';
import type { PendingFolderBrowse } from '../../domain/entities/folder-browse-request.js';
import type { InboundSourceDeps, InboundSourceHandle } from '../contract.js';

/**
 * One row of `api.folderBrowse.daemonPending`. This schema is the runtime check of the
 * `PendingFolderBrowse` entity. Unknown fields are dropped.
 */
const pendingRowSchema = z.union([
  z.object({
    request: z.literal('listing'),
    browseId: z.string(),
    navSeq: z.number(),
    path: z.string().nullable(),
    showHidden: z.boolean(),
    filter: z.string().nullable(),
  }),
  z.object({
    request: z.literal('search'),
    browseId: z.string(),
    navSeq: z.number(),
    path: z.string(),
    showHidden: z.boolean(),
    query: z.string(),
    kind: z.enum(FOLDER_BROWSE_SEARCH_KINDS),
  }),
]) satisfies z.ZodType<PendingFolderBrowse>;

/** Receives one accepted snapshot of pending rows. It never awaits. */
export type FolderBrowsePendingHandler = (rows: readonly PendingFolderBrowse[]) => void;

/**
 * Parse one snapshot into pending rows. A row that does not match the contract is logged and
 * skipped, so the other rows are still served. Null means the payload is not an array, so the
 * caller keeps the previous snapshot and nothing in flight is dropped.
 */
function parsePendingRows(payload: unknown): PendingFolderBrowse[] | null {
  if (!Array.isArray(payload)) return null;
  const rows: PendingFolderBrowse[] = [];
  for (const item of payload) {
    const parsed = pendingRowSchema.safeParse(item);
    if (parsed.success) {
      rows.push(parsed.data);
      continue;
    }
    console.warn(`[inbound:folder-browse] pending row ignored: ${parsed.error.message}`);
  }
  return rows;
}

export function startFolderBrowseSubscriber(
  deps: InboundSourceDeps,
  onPending: FolderBrowsePendingHandler
): InboundSourceHandle {
  const sessionId = deps.sessionId as SessionId;
  const unsubscribe = deps.wsClient.onUpdate(
    api.folderBrowse.daemonPending,
    { sessionId, machineId: deps.machineId },
    (payload: unknown) => {
      const rows = parsePendingRows(payload);
      if (rows !== null) onPending(rows);
    },
    (error: unknown) => {
      console.warn(
        `[inbound:folder-browse] subscription error: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  );

  return {
    stop: () => {
      unsubscribe();
    },
  };
}
