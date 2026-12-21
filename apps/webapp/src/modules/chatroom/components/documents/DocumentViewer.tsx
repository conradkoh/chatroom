'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { useDocumentTemplate } from '../../hooks/useDocumentTemplate';
import { formatTimestamp } from '../../utils/chatroomTimestamp';
import { RICH_TEXT_BODY_LABELS } from '../../utils/richTextBodyLabels';
import { ErrorBoundary } from '../ErrorBoundary';
import { DocumentBody } from './DocumentBody';
import { DocumentCitation } from './DocumentCitation';
import { DocumentDownloadMenu } from './DocumentDownloadMenu';
import { DocumentKindBadge } from './DocumentKindBadge';
import {
  classifyDocumentLoadError,
  documentFailureCopy,
  resolveDocumentView,
  type DocumentLoadFailure,
  type DocumentVersionEntry,
  type DocumentViewEntry,
  type DocumentViewMode,
} from './documentPresentation';
import {
  DOCUMENT_BODY_REGION,
  DOCUMENT_META_LABEL,
  DOCUMENT_NOTICE_ACTION,
  DOCUMENT_RETRY_CONTROL,
  DOCUMENT_VIEW_STRIP,
} from './documentStyles';
import { DocumentTemplatePanel } from './DocumentTemplatePanel';
import { DocumentVersionPicker } from './DocumentVersionPicker';
import { DocumentViewTabs } from './DocumentViewTabs';
import { getSenderClasses } from '../timeline/timelineRowStyles';

import { InlineFeedback } from '@/components/inline-feedback';
import { handleRichTextRegionKeyDown } from '@/components/markdown-editor/richTextInteraction';
import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
} from '@/components/ui/fixed-modal';
import { Tabs, TabsContent } from '@/components/ui/tabs';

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

// The mount/identity guards are the whole point of this component: `isOpen` short-circuits
// before any hook work, and `targetIdentity` is what makes a target swap reset the child.
// fallow-ignore-next-line complexity
export function DocumentViewer({ isOpen, onClose, target }: DocumentViewerProps) {
  const [attempt, setAttempt] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  if (!isOpen) return null;
  // A malformed row (the writer always sets all five columns) has no id to read:
  // render the not-found state without issuing a query for ''.
  const hasDocumentId = target.documentId.trim().length > 0;
  // A direct target replacement inside one mount must reset view mode, pinned version and
  // scroll memory together; live revisions must not (they keep the same identity).
  const targetIdentity = `${target.chatroomId}:${target.documentId}:${target.expectVersion ?? 'latest'}`;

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
        <FixedModalBody ref={bodyRef} className="overscroll-contain">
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
              <DocumentViewerData key={targetIdentity} target={target} bodyRef={bodyRef} />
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
function DocumentViewerData({
  target,
  bodyRef,
}: {
  target: DocumentViewerTarget;
  bodyRef: RefObject<HTMLDivElement | null>;
}) {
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
  const [view, setView] = useState<DocumentViewMode>('document');
  const scrollByView = useRef<Record<DocumentViewMode, number>>({ document: 0, template: 0 });
  const pendingDocumentFocus = useRef(false);
  const documentRegionRef = useRef<HTMLDivElement>(null);

  // '' until the document resolves: the provider answers `unsupported` without reading,
  // and no tab or panel mounts in that state.
  const resolvedKind = doc?.kind?.trim() ?? '';
  const template = useDocumentTemplate(resolvedKind);

  const changeView = (next: string) => {
    const destination: DocumentViewMode = next === 'template' ? 'template' : 'document';
    const body = bodyRef.current;
    if (body) scrollByView.current[view] = body.scrollTop;
    setView(destination);
  };

  // Restore the destination view's own offset after the panel commits.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = scrollByView.current[view];
  }, [bodyRef, view]);

  // `Read the document` moves focus into the region; activating the tab leaves it on the tab.
  useEffect(() => {
    if (view !== 'document' || !pendingDocumentFocus.current) return;
    pendingDocumentFocus.current = false;
    documentRegionRef.current?.focus();
  }, [view]);

  if (doc === undefined) return <DocumentViewerLoading />;

  const resolved = resolveDocumentView(doc, versions, pinnedVersion);
  const latestVersion = doc.version;
  const citedOlder = target.expectVersion !== undefined && target.expectVersion < latestVersion;
  const notice = resolved.isPinnedOlder
    ? {
        title: 'Viewing an older version',
        message: `Version ${resolved.displayVersion} of ${latestVersion}. The latest is version ${latestVersion}.`,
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

  const showDocument = () => {
    pendingDocumentFocus.current = true;
    changeView('document');
  };

  return (
    <Tabs value={view} onValueChange={changeView} className="flex flex-col gap-0">
      <div className={DOCUMENT_VIEW_STRIP}>
        <DocumentViewTabs />
        <div className="flex flex-col gap-2 px-4 pb-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:py-2">
          <DocumentCitation
            documentId={resolved.artifactId}
            version={resolved.displayVersion}
            latestVersion={latestVersion}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className={DOCUMENT_META_LABEL}>Version</span>
            <DocumentVersionPicker
              versions={versions}
              displayVersion={resolved.displayVersion}
              onSelect={(version) => setPinnedVersion(version === latestVersion ? null : version)}
            />
            {versions !== undefined && (
              <span className="hidden font-mono text-[10px] tabular-nums text-chatroom-text-muted sm:inline">
                {formatTimestampForViewer(versions, resolved.displayVersion, doc.createdAt)}
              </span>
            )}
            <DocumentDownloadMenu
              documentId={resolved.artifactId}
              version={resolved.displayVersion}
              kind={doc.kind}
              label={target.label}
              content={resolved.content}
              timestamp={
                versions?.find((entry) => entry.version === resolved.displayVersion)?.createdAt ??
                doc.createdAt
              }
            />
          </div>
          <span role="status" aria-live="polite" className="sr-only">
            {`Showing version ${resolved.displayVersion} of ${latestVersion}`}
          </span>
        </div>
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
      <TabsContent value="document">
        <div
          ref={documentRegionRef}
          role="region"
          aria-label={RICH_TEXT_BODY_LABELS.document}
          tabIndex={0}
          onKeyDown={handleRichTextRegionKeyDown}
          className={DOCUMENT_BODY_REGION}
        >
          <DocumentBody content={resolved.content} mimeType={resolved.mimeType} />
        </div>
      </TabsContent>
      <TabsContent value="template">
        <DocumentTemplatePanel
          kind={resolvedKind}
          state={template.state}
          onRetry={template.retry}
          onShowDocument={showDocument}
        />
      </TabsContent>
    </Tabs>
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
