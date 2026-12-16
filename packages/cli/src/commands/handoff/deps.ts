/** Handoff Deps — dependency interfaces for the handoff command. */

import type { HandoffTargetDelivery } from '@workspace/backend/src/domain/usecase/message/handoff-target-delivery.js';

import type { BackendOps, SessionOps } from '../../infrastructure/deps/index.js';

export type HandoffResult = {
  success: boolean;
  error?:
    | {
        message: string;
        code?: string | undefined;
        suggestedTarget?: string | undefined;
        suggestedTargets?: string[] | undefined;
      }
    | undefined;
  supportsNativeIntegration?: boolean | undefined;
  newTaskId?: string | null | undefined;
  /**
   * True when a replayed terminal handoff deleted the freshly uploaded files
   * instead of binding them. The CLI warns because the files were never
   * delivered to the user.
   */
  attachmentsDiscarded?: boolean | undefined;
  /** Additive delivery snapshot returned when the caller requests it. */
  targetDelivery?: HandoffTargetDelivery | undefined;
};

export interface HandoffGatewayOps {
  handoff(args: {
    sessionId: string;
    chatroomId: string;
    senderRole: string;
    content: string;
    targetRole: string;
    /** Bound attachment ids, in the order the files were supplied. */
    attachedFileIds?: string[] | undefined;
    /** Version-pinned artifact ids the handoff references, in the order supplied. */
    attachedArtifactIds?: string[] | undefined;
  }): Promise<HandoffResult>;
}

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
