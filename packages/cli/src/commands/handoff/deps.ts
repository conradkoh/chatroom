/** Handoff Deps — dependency interfaces for the handoff command. */

import type { HandoffGatewayOps } from '../../infrastructure/cli-gateway/contract.js';
import type { BackendOps, SessionOps } from '../../infrastructure/deps/index.js';

export type {
  HandoffGatewayOps,
  HandoffResult,
} from '../../infrastructure/cli-gateway/contract.js';

/** A pending upload reservation returned by `beginUpload`. */
export interface FileAttachmentUploadReservation {
  attachmentId: string;
  uploadUrl: string;
  /**
   * Deployment site origin, set only when the backend declares it. Older
   * backends omit it, so the guard falls back to its original origin rules.
   */
  siteOrigin?: string;
}

/**
 * Port for the file-attachment upload lifecycle.
 *
 * The CLI uploads bytes straight to the URL returned by `beginUpload`; bytes
 * never pass through the daemon socket or the handoff gateway. `uploadBytes`
 * throws `FileAttachmentUploadError` when the HTTP action rejects the upload.
 */
export interface FileAttachmentUploaderOps {
  beginUpload(args: {
    sessionId: string;
    chatroomId: string;
    senderRole: string;
    filename: string;
    sizeBytes: number;
  }): Promise<FileAttachmentUploadReservation>;
  uploadBytes(args: {
    sessionId: string;
    attachmentId: string;
    uploadUrl: string;
    /** Deployment site origin returned by `beginUpload`, when the backend sends it. */
    siteOrigin?: string;
    bytes: Uint8Array;
  }): Promise<void>;
  discardUploads(args: { sessionId: string; attachmentIds: string[] }): Promise<void>;
}

/** Structured failure returned by the upload HTTP action. */
export class FileAttachmentUploadError extends Error {
  readonly code: string;

  readonly httpStatus: number;

  constructor(args: { code: string; message: string; httpStatus: number }) {
    super(args.message);
    this.name = 'FileAttachmentUploadError';
    this.code = args.code;
    this.httpStatus = args.httpStatus;
  }
}

export interface HandoffDeps {
  gateway: HandoffGatewayOps;
  session: SessionOps;
  /** Test-only backend compatibility; production defaults never use this. */
  backend: BackendOps;
  attachmentUploader: FileAttachmentUploaderOps;
}
