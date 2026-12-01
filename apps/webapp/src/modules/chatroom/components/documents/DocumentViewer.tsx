'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useState } from 'react';

import { formatTimestamp } from '../../utils/chatroomTimestamp';
import { ErrorBoundary } from '../ErrorBoundary';
import { DocumentBody } from './DocumentBody';
import { DocumentCitation } from './DocumentCitation';
import { DocumentKindBadge } from './DocumentKindBadge';
import {
  classifyDocumentLoadError,
  documentFailureCopy,
  resolveDocumentView,
  type DocumentLoadFailure,
  type DocumentVersionEntry,
  type DocumentViewEntry,
} from './documentPresentation';
import {
  DOCUMENT_BODY_REGION,
  DOCUMENT_META_LABEL,
  DOCUMENT_NOTICE_ACTION,
  DOCUMENT_RETRY_CONTROL,
} from './documentStyles';
import { DocumentVersionPicker } from './DocumentVersionPicker';
import { getSenderClasses } from '../timeline/timelineRowStyles';

import { InlineFeedback } from '@/components/inline-feedback';
import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
} from '@/components/ui/fixed-modal';

export interface DocumentViewerTarget {
  chatroomId: Id<'chatroom_rooms'>;
  documentId: string;
  expectVersion?: number;
  label: string;
  kind?: string;
  authorRole?: string;
}

export interface DocumentViewerProps {
  isOpen: boolean;
  onClose: () => void;
  target: DocumentViewerTarget;
}

/** The displayed version's own timestamp when the chain has it; else the document's createdAt. */
function formatTimestampForViewer(
  versions: DocumentVersionEntry[] | undefined,
  displayVersion: number,
  fallbackCreatedAt: number
): string {
  const row = versions?.find((version) => version.version === displayVersion);
  return formatTimestamp(row?.createdAt ?? fallbackCreatedAt);
}

export function DocumentViewer({ isOpen, onClose, target }: DocumentViewerProps) {
  const [attempt, setAttempt] = useState(0);
  if (!isOpen) return null;
  // A malformed row (the writer always sets all five columns) has no id to read:
  // render the not-found state without issuing a query for ''.
  const hasDocumentId = target.documentId.trim().length > 0;

  return (
    <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-3xl" className="sm:h-[80vh]">
      <FixedModalContent>
        <FixedModalHeader onClose={onClose}>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <DocumentKindBadge kind={target.kind} />
              {target.authorRole && (
                <span className={getSenderClasses(target.authorRole)}>{target.authorRole}</span>
              )}
            </div>
            <h2
              data-testid="document-viewer-title"
              title={target.label}
              className="truncate text-sm font-bold leading-5 text-chatroom-text-primary"
            >
              {target.label}
            </h2>
          </div>
        </FixedModalHeader>
        <FixedModalBody className="overscroll-contain">
          {hasDocumentId ? (
            <ErrorBoundary
              resetKey={`${target.documentId}:${attempt}`}
              fallback={(error) => (
                <DocumentViewerFailure
                  target={target}
                  failure={classifyDocumentLoadError(error)}
                  onRetry={() => setAttempt((value) => value + 1)}
                />
              )}
            >
              <DocumentViewerData target={target} />
            </ErrorBoundary>
          ) : (
            <DocumentViewerFailure
              target={target}
              failure="not-found"
              onRetry={() => setAttempt((value) => value + 1)}
            />
          )}
        </FixedModalBody>
      </FixedModalContent>
    </FixedModal>
  );
}

// fallow-ignore-next-line complexity
function DocumentViewerData({ target }: { target: DocumentViewerTarget }) {
  const doc = useSessionQuery(api.documents.get, {
    chatroomId: target.chatroomId,
    documentId: target.documentId,
    ...(target.expectVersion !== undefined ? { expectVersion: target.expectVersion } : {}),
  }) as DocumentViewEntry | undefined;

  const versions = useSessionQuery(
    api.artifacts.getVersions,
    doc?.groupId ? { artifactGroupId: doc.groupId } : 'skip'
  ) as DocumentVersionEntry[] | undefined;

  const [pinnedVersion, setPinnedVersion] = useState<number | null>(null);

  if (doc === undefined) return <DocumentViewerLoading />;

  const view = resolveDocumentView(doc, versions, pinnedVersion);
  const latestVersion = doc.version;
  const citedOlder = target.expectVersion !== undefined && target.expectVersion < latestVersion;
  const notice = view.isPinnedOlder
    ? {
        title: 'Viewing an older version',
        message: `Version ${view.displayVersion} of ${latestVersion}. The latest is version ${latestVersion}.`,
        actionLabel: 'Show latest version',
        onAction: () => setPinnedVersion(null),
      }
    : citedOlder
      ? {
          title: 'Newer version exists',
          message: `You opened version ${target.expectVersion}. This document is now at version ${latestVersion}.`,
          actionLabel: `View version ${target.expectVersion}`,
          onAction: () => setPinnedVersion(target.expectVersion ?? null),
        }
      : null;

  return (
    <>
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-chatroom-border bg-chatroom-bg-tertiary px-4 py-2 sm:flex-row sm:items-center sm:justify-between">
        <DocumentCitation
          documentId={view.artifactId}
          version={view.displayVersion}
          latestVersion={latestVersion}
        />
        <div className="flex min-w-0 items-center gap-2">
          <span className={DOCUMENT_META_LABEL}>Version</span>
          <DocumentVersionPicker
            versions={versions}
            displayVersion={view.displayVersion}
            onSelect={(version) => setPinnedVersion(version === latestVersion ? null : version)}
          />
          {versions !== undefined && (
            <span className="hidden font-mono text-[10px] tabular-nums text-chatroom-text-muted sm:inline">
              {formatTimestampForViewer(versions, view.displayVersion, doc.createdAt)}
            </span>
          )}
        </div>
        <span role="status" aria-live="polite" className="sr-only">
          {`Showing version ${view.displayVersion} of ${latestVersion}`}
        </span>
      </div>
      {notice && (
        <div className="flex flex-wrap items-start gap-2 px-4 pt-3">
          <InlineFeedback
            feedback={{ id: 1, tone: 'info', title: notice.title, message: notice.message }}
            className="min-w-0 flex-1"
          />
          <button type="button" className={DOCUMENT_NOTICE_ACTION} onClick={notice.onAction}>
            {notice.actionLabel}
          </button>
        </div>
      )}
      <div
        role="region"
        aria-label="Document content"
        tabIndex={0}
        className={DOCUMENT_BODY_REGION}
      >
        <DocumentBody content={view.content} mimeType={view.mimeType} />
      </div>
    </>
  );
}

function DocumentViewerFailure({
  target,
  failure,
  onRetry,
}: {
  target: DocumentViewerTarget;
  failure: DocumentLoadFailure;
  onRetry: () => void;
}) {
  const copy = documentFailureCopy(failure);
  return (
    <>
      <div className="sticky top-0 z-10 border-b border-chatroom-border bg-chatroom-bg-tertiary px-4 py-2">
        <DocumentCitation
          documentId={target.documentId || null}
          version={target.expectVersion ?? null}
        />
      </div>
      <div className="flex flex-wrap items-start gap-2 px-4 py-3">
        <InlineFeedback
          feedback={{ id: 1, tone: 'error', title: copy.title, message: copy.message }}
          className="min-w-0 flex-1"
        />
        <button
          type="button"
          data-testid="document-retry"
          className={DOCUMENT_RETRY_CONTROL}
          onClick={onRetry}
        >
          Retry
        </button>
      </div>
    </>
  );
}

function DocumentViewerLoading() {
  return (
    <div role="status" aria-label="Loading document" aria-busy="true">
      <div aria-hidden="true">
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-chatroom-border bg-chatroom-bg-tertiary px-4 py-2">
          <div className="h-3 w-10 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
          <div className="h-3 w-56 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
          <div className="ml-auto h-7 w-32 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
        </div>
        <div className="space-y-3 px-4 py-4">
          {[92, 78, 85, 64].map((width, index) => (
            <div
              key={width}
              className="h-3 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
              style={{ width: `${width}%`, animationDelay: `${index * 150}ms` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
