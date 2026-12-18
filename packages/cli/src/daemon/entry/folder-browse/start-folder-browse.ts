/**
 * Folder browse subscription — answers pending browse rows from this machine.
 *
 * The pending-row query is the non-serial transport for interactive, many-short-request work:
 * it never touches the machine command inbox or its serial tail. `stop` unsubscribes and then
 * stops the service, so no report is attempted after shutdown.
 */

import { FOLDER_BROWSE_SEARCH_KINDS } from '@workspace/shared/domain/folder-browse';
import type { ConvexClient } from 'convex/browser';
import { z } from 'zod';

import { api } from '../../../api.js';
import type { BackendOps } from '../../../infrastructure/deps/index.js';
import { listBrowseDirectory } from '../../../infrastructure/local-actions/list-browse-directory.js';
import { searchBrowseEntries } from '../../../infrastructure/local-actions/search-browse-entries.js';
import { getErrorMessage } from '../../../utils/convex-error.js';
import {
  createFolderBrowseService,
  type PendingFolderBrowse,
} from '../../domain/usecase/folder-browse-service.js';
import { asConvexSessionId, type SessionId } from '../daemon-types.js';
import { formatTimestamp } from '../daemon-utils.js';

/**
 * One row of `api.folderBrowse.daemonPending`. This schema is the runtime check of the pending-row
 * contract; `PendingFolderBrowse` is the type the service works with. Unknown fields are dropped.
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
]);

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
    console.warn(
      `[${formatTimestamp()}] ⚠️  Folder browse pending row ignored: ${parsed.error.message}`
    );
  }
  return rows;
}

/** Minimal session identity needed by startFolderBrowse. */
export interface FolderBrowseSession {
  readonly sessionId: SessionId;
  readonly machineId: string;
  readonly backend: BackendOps;
}

/** Subscribes to pending folder-browse rows for this machine; returns a stop handle. */
export function startFolderBrowse(
  session: FolderBrowseSession,
  wsClient: ConvexClient
): { stop: () => void } {
  const service = createFolderBrowseService({
    listDirectory: listBrowseDirectory,
    searchDirectory: searchBrowseEntries,
    reportListing: ({ browseId, navSeq, result }) =>
      session.backend.mutation(api.folderBrowse.reportListing, {
        sessionId: asConvexSessionId(session.sessionId),
        machineId: session.machineId,
        browseId,
        navSeq,
        result,
      }),
  });

  const unsubscribe = wsClient.onUpdate(
    api.folderBrowse.daemonPending,
    { sessionId: asConvexSessionId(session.sessionId), machineId: session.machineId },
    (payload: unknown) => {
      const rows = parsePendingRows(payload);
      if (rows !== null) service.onPending(rows);
    },
    (error: unknown) => {
      console.warn(
        `[${formatTimestamp()}] ⚠️  Folder browse subscription error: ${getErrorMessage(error)}`
      );
    }
  );

  return {
    stop: () => {
      unsubscribe();
      service.stop();
    },
  };
}
