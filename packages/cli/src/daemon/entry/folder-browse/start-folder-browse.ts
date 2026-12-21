/**
 * Folder-browse composition — builds the pending-row handler and starts the inbound source.
 *
 * The source in `inbound/pending-rows/folder-browse.ts` owns the `folderBrowse.daemonPending`
 * watch and normalizes each snapshot. This module builds the `FolderBrowseService` handler with
 * its local-action and report ports. `stop` stops the source and then the service, so no report
 * is attempted after shutdown.
 */

import { api } from '../../../api.js';
import type { BackendOps } from '../../../infrastructure/deps/index.js';
import { listBrowseDirectory } from '../../../infrastructure/local-actions/list-browse-directory.js';
import { searchBrowseEntries } from '../../../infrastructure/local-actions/search-browse-entries.js';
import { createFolderBrowseService } from '../../domain/usecase/folder-browse-service.js';
import type { InboundSourceDeps } from '../../inbound/contract.js';
import { startFolderBrowseSubscriber } from '../../inbound/pending-rows/folder-browse.js';
import { asConvexSessionId } from '../../../utils/session-id.js';

/** Session identity, backend port, and WebSocket client needed by startFolderBrowse. */
export interface FolderBrowseSession extends InboundSourceDeps {
  readonly backend: BackendOps;
}

/** Builds the folder-browse handler and starts the pending-row source; returns a stop handle. */
export function startFolderBrowse(session: FolderBrowseSession): { stop: () => void } {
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

  const source = startFolderBrowseSubscriber(session, (rows) => service.onPending(rows));

  return {
    stop: () => {
      source.stop();
      service.stop();
    },
  };
}
