'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { useDocumentTemplate } from '../../hooks/useDocumentTemplate';
import { formatTimestamp } from '../../utils/chatroomTimestamp';
import { ErrorBoundary } from '../ErrorBoundary';
import { DocumentBody } from './DocumentBody';
import { DocumentCitation } from './DocumentCitation';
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
import type { DocumentViewerTarget } from './DocumentViewer';
import { DocumentViewTabs } from './DocumentViewTabs';

import { InlineFeedback } from '@/components/inline-feedback';
import { Tabs, TabsContent } from '@/components/ui/tabs';

export interface DocumentReaderProps {
  target: DocumentViewerTarget;
  /** The host's scroll element (modal body or inline pane body); the view strip sticks to it. */
  scrollRef?: RefObject<HTMLDivElement | null>;
  /**
   * What a target swap resets against. Defaults to the target's own id, so a new document
   * resets view mode, pin and scroll memory. The inline view passes the document's group id,
   * so a revision (new row id, same group) leaves the reader as it is.
   */
  identity?: string;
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

// The mount/identity guards are the whole point: an empty id renders not-found without a
// query, and `targetIdentity` is what makes a target swap reset view mode, pin and scroll.
// fallow-ignore-next-line complexity
export function DocumentReader({ target, scrollRef, identity }: DocumentReaderProps) {
  const [attempt, setAttempt] = useState(0);
  // A malformed row (the writer always sets all five columns) has no id to read.
  const hasDocumentId = target.documentId.trim().length > 0;
  // A direct target replacement inside one mount must reset view mode, pinned version and
  // scroll memory together; live revisions must not (they keep the same identity). A host that
  // re-points the target at a new row id for the same document passes `identity` to say so.
  const targetIdentity =
    identity ?? `${target.chatroomId}:${target.documentId}:${target.expectVersion ?? 'latest'}`;

  if (!hasDocumentId) {
    return (
      <DocumentReaderFailure
        target={target}
        failure="not-found"
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }

  return (
    <ErrorBoundary
      resetKey={`${target.documentId}:${attempt}`}
      fallback={(error) => (
        <DocumentReaderFailure
          target={target}
          failure={classifyDocumentLoadError(error)}
          onRetry={() => setAttempt((value) => value + 1)}
        />
      )}
    >
      <DocumentReaderData key={targetIdentity} target={target} scrollRef={scrollRef} />
    </ErrorBoundary>
  );
}

// fallow-ignore-next-line complexity
function DocumentReaderData({
  target,
  scrollRef,
}: {
  target: DocumentViewerTarget;
  scrollRef?: RefObject<HTMLDivElement | null>;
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

  // One handler must coerce the tab value, save the outgoing offset and commit the mode.
  // fallow-ignore-next-line complexity
  const changeView = (next: string) => {
    const destination: DocumentViewMode = next === 'template' ? 'template' : 'document';
    const body = scrollRef?.current ?? null;
    if (body) scrollByView.current[view] = body.scrollTop;
    setView(destination);
  };

  // Restore the destination view's own offset after the panel commits.
  useLayoutEffect(() => {
    const body = scrollRef?.current ?? null;
    if (body) body.scrollTop = scrollByView.current[view];
  }, [scrollRef, view]);

  // `Read the document` moves focus into the region; activating the tab leaves it on the tab.
  useEffect(() => {
    if (view !== 'document' || !pendingDocumentFocus.current) return;
    pendingDocumentFocus.current = false;
    documentRegionRef.current?.focus();
  }, [view]);

  if (doc === undefined) return <DocumentReaderLoading />;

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
          <div className="flex min-w-0 items-center gap-2">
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
          aria-label="Document content"
          tabIndex={0}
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

function DocumentReaderFailure({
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

function DocumentReaderLoading() {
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
