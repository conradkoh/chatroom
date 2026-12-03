'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { FileClock, XIcon } from 'lucide-react';
import { memo, useId, useRef, useState, type ReactNode, type RefObject } from 'react';

import { PromptRecordArtifactSection } from './PromptRecordArtifactSection';
import type { Message } from '../../../types/message';
import {
  deliveryEmptyMessage,
  deliveryMeta,
  deliveryProvenanceLabel,
  deliveryProvenanceWithTime,
  PROMPT_RECORD_COPY,
  sentLabel,
  systemEmptyMessage,
  systemMeta,
  templateEmptyMessage,
  templateMeta,
  type PromptRecordView,
} from '../lib/promptRecordLabels';

import { InlineFeedback } from '@/components/inline-feedback';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { ErrorBoundary } from '@/modules/chatroom/components/ErrorBoundary';

/** Switcher segments in fixed order; `name` reuses the section title as the accessible name. */
const ARTIFACTS = [
  {
    id: 'system',
    label: PROMPT_RECORD_COPY.switcherSystem,
    name: PROMPT_RECORD_COPY.sectionSystem,
  },
  {
    id: 'delivery',
    label: PROMPT_RECORD_COPY.switcherDelivery,
    name: PROMPT_RECORD_COPY.sectionDelivery,
  },
  {
    id: 'template',
    label: PROMPT_RECORD_COPY.switcherTemplate,
    name: PROMPT_RECORD_COPY.sectionTemplate,
  },
] as const;

/** Which artifact the mobile reader shows. At `sm+` all three panes render. */
type ArtifactId = (typeof ARTIFACTS)[number]['id'];

export interface PromptRecordDialogProps {
  chatroomId: string;
  message: Message;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The control that opened the record; focus returns here on close. */
  finalFocusRef: RefObject<HTMLElement | null>;
}

/**
 * Read-only record of what an agent was sent for one delivered row.
 *
 * The prompt text is read lazily and only while the record is open (prd R8).
 * The query body is the only thing inside the retry boundary, so a thrown read
 * leaves the title and close button mounted. `overlayPortalContainer` elevates a
 * nested record to `z-[100]` automatically; this file adds no stacking constant.
 *
 * Below `sm` the record is a full-bleed sheet showing one artifact at a time behind
 * the switcher; at `sm+` the switcher is `display:none` and all three panes render,
 * which is the desktop stack this record has always had.
 */
export const PromptRecordDialog = memo(function PromptRecordDialog({
  chatroomId,
  message,
  open,
  onOpenChange,
  finalFocusRef,
}: PromptRecordDialogProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [retry, setRetry] = useState(0);
  // Lives here, above the `retry`-keyed body, so a retry keeps the open artifact.
  const [activeArtifact, setActiveArtifact] = useState<ArtifactId>('system');

  const selectArtifact = (next: ArtifactId) => {
    setActiveArtifact(next);
    // One scrolling pane: a switch starts at the top of the newly shown artifact.
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A closed record reopens on the system artifact.
        if (!next) setActiveArtifact('system');
        onOpenChange(next);
      }}
    >
      <DialogContent
        data-testid="prompt-record-dialog"
        showCloseButton={false}
        initialFocus={bodyRef}
        finalFocus={finalFocusRef}
        className="flex! flex-col min-h-0 gap-0! p-0! max-sm:top-0! max-sm:left-0! max-sm:translate-x-0! max-sm:translate-y-0! max-sm:w-full! max-sm:max-w-full! max-sm:h-[100dvh]! max-sm:max-h-[100dvh]! max-sm:border-0! sm:max-w-2xl! sm:max-h-[80vh] motion-reduce:animate-none! motion-reduce:duration-0!"
      >
        <div
          data-testid="prompt-record-header"
          className="flex shrink-0 items-start justify-between gap-3 border-b border-chatroom-border px-4 py-2"
        >
          <div className="flex min-w-0 flex-col gap-1 py-1">
            <DialogTitle className="flex items-center gap-1.5 text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
              <FileClock size={14} aria-hidden="true" />
              {PROMPT_RECORD_COPY.title}
            </DialogTitle>
            <DialogDescription className="text-[10px] leading-4 text-chatroom-text-muted">
              {PROMPT_RECORD_COPY.subtitle}
            </DialogDescription>
          </div>
          <DialogClose
            aria-label="Close"
            data-testid="prompt-record-close"
            className="flex size-8 shrink-0 items-center justify-center rounded-none text-chatroom-text-muted transition-colors hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
          >
            <XIcon size={16} aria-hidden="true" />
          </DialogClose>
        </div>

        <DialogScrollBody
          ref={bodyRef}
          tabIndex={0}
          role="region"
          aria-label={PROMPT_RECORD_COPY.title}
          data-testid="prompt-record-body"
          className="px-0 py-0 overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
        >
          <ErrorBoundary
            resetKey={`${message._id}:${retry}`}
            fallback={() => <PromptRecordError onRetry={() => setRetry((value) => value + 1)} />}
          >
            <PromptRecordBody
              key={retry}
              chatroomId={chatroomId}
              messageId={message._id}
              open={open}
              activeArtifact={activeArtifact}
              onSelectArtifact={selectArtifact}
            />
          </ErrorBoundary>
        </DialogScrollBody>
      </DialogContent>
    </Dialog>
  );
});

/**
 * Mobile-only artifact switcher: a `role="group"` of `aria-pressed` toggles (this repo's
 * idiom — `SketchColorPicker` uses it; there is no `role="tablist"` precedent) rather than a
 * tab widget. `sm:hidden` keeps the desktop stack intact and the DOM order unchanged.
 */
function PromptRecordSwitcher({
  activeArtifact,
  onSelectArtifact,
  idPrefix,
}: {
  activeArtifact: ArtifactId;
  onSelectArtifact: (next: ArtifactId) => void;
  idPrefix: string;
}) {
  return (
    <div
      data-testid="prompt-record-switcher"
      role="group"
      aria-label={PROMPT_RECORD_COPY.switcherLabel}
      className="sticky top-0 z-20 -mx-3 flex h-9 items-stretch gap-1 border-b border-chatroom-border bg-chatroom-bg-primary px-3 sm:hidden"
    >
      {ARTIFACTS.map(({ id, label, name }) => (
        <button
          key={id}
          type="button"
          aria-pressed={activeArtifact === id}
          aria-controls={`${idPrefix}-pane-${id}`}
          aria-label={name}
          data-testid={`prompt-record-tab-${id}`}
          onClick={() => onSelectArtifact(id)}
          className={cn(
            'flex flex-1 items-center justify-center border-b-2 text-[10px] font-bold uppercase tracking-wide transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent',
            activeArtifact === id
              ? 'border-chatroom-accent text-chatroom-accent'
              : 'border-transparent text-chatroom-text-muted hover:text-chatroom-text-secondary'
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * One artifact pane. The active pane is `block`; the inactive ones stay mounted as
 * `hidden sm:block`, so below `sm` only one is shown and at `sm+` all three are. Add no
 * other class to this wrapper — the component test asserts its exact class tokens.
 */
function PromptRecordPane({
  idPrefix,
  artifact,
  active,
  children,
}: {
  idPrefix: string;
  artifact: ArtifactId;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={`${idPrefix}-pane-${artifact}`}
      data-testid={`prompt-record-pane-${artifact}`}
      className={active ? 'block' : 'hidden sm:block'}
    >
      {children}
    </div>
  );
}

/** The only prompt-text read in the app: skipped until a reader opens the record. */
// fallow-ignore-next-line complexity
function PromptRecordBody({
  chatroomId,
  messageId,
  open,
  activeArtifact,
  onSelectArtifact,
}: {
  chatroomId: string;
  messageId: string;
  open: boolean;
  /** Which artifact the mobile reader shows; all three render at `sm+`. */
  activeArtifact: ArtifactId;
  onSelectArtifact: (next: ArtifactId) => void;
}) {
  // Before the early returns below: a hook may not follow a conditional return.
  const idPrefix = useId();
  const record = useSessionQuery(
    api.promptRecords.getRecord,
    open
      ? {
          chatroomId: chatroomId as Id<'chatroom_rooms'>,
          messageId: messageId as Id<'chatroom_messages'>,
        }
      : 'skip'
  );

  if (record === undefined) return <PromptRecordSkeleton />;
  if (record.kind !== 'record') return <PromptRecordState record={record} />;

  return (
    <div className="flex flex-col gap-2 p-3">
      <p
        data-testid="prompt-record-provenance"
        className="font-mono text-[10px] leading-4 text-chatroom-text-muted"
      >
        {deliveryProvenanceLabel(record.delivery)}
      </p>

      <PromptRecordSwitcher
        activeArtifact={activeArtifact}
        onSelectArtifact={onSelectArtifact}
        idPrefix={idPrefix}
      />

      <PromptRecordPane idPrefix={idPrefix} artifact="system" active={activeArtifact === 'system'}>
        <PromptRecordArtifactSection
          testId="prompt-record-system"
          title={PROMPT_RECORD_COPY.sectionSystem}
          meta={systemMeta(record.systemPrompt)}
          text={record.systemPrompt.kind === 'captured' ? record.systemPrompt.text : null}
          emptyMessage={systemEmptyMessage(record.systemPrompt)}
          copyLabel="system prompt"
        />
      </PromptRecordPane>
      <PromptRecordPane
        idPrefix={idPrefix}
        artifact="delivery"
        active={activeArtifact === 'delivery'}
      >
        <PromptRecordArtifactSection
          testId="prompt-record-delivery"
          title={PROMPT_RECORD_COPY.sectionDelivery}
          meta={deliveryMeta(record.deliveryPrompt, record.delivery)}
          text={record.deliveryPrompt.kind === 'captured' ? record.deliveryPrompt.text : null}
          emptyMessage={deliveryEmptyMessage()}
          copyLabel="delivery prompt"
        />
      </PromptRecordPane>
      <PromptRecordPane
        idPrefix={idPrefix}
        artifact="template"
        active={activeArtifact === 'template'}
      >
        <PromptRecordArtifactSection
          testId="prompt-record-template"
          title={PROMPT_RECORD_COPY.sectionTemplate}
          meta={templateMeta(record.handoffTemplate)}
          text={record.handoffTemplate.kind === 'captured' ? record.handoffTemplate.text : null}
          emptyMessage={templateEmptyMessage(record.handoffTemplate)}
          copyLabel="handoff template"
        />
      </PromptRecordPane>
    </div>
  );
}

/** Three blocks mirroring the three sections; the title is already in the header. */
function PromptRecordSkeleton() {
  return (
    <div
      data-testid="prompt-record-loading"
      role="status"
      aria-busy="true"
      aria-label={PROMPT_RECORD_COPY.loading}
      className="flex flex-col gap-2 p-3"
    >
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          aria-hidden="true"
          className="animate-pulse border border-chatroom-border motion-reduce:animate-none"
          style={{ animationDelay: `${index * 150}ms` }}
        >
          <div className="flex items-center justify-between gap-3 border-b border-chatroom-border px-3 py-2">
            <div className="h-2.5 w-28 bg-chatroom-text-muted/30" />
            <div className="h-5 w-6 bg-chatroom-text-muted/30" />
          </div>
          <div className="flex flex-col gap-1.5 p-3">
            <div className="h-2 w-full bg-chatroom-text-muted/30" />
            <div className="h-2 w-11/12 bg-chatroom-text-muted/30" />
            <div className="h-2 w-2/3 bg-chatroom-text-muted/30" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The alert and its Retry action stay beside each other; no popup or toast. */
function PromptRecordError({ onRetry }: { onRetry: () => void }) {
  return (
    <div data-testid="prompt-record-error" className="flex flex-wrap items-start gap-2 px-4 py-3">
      <InlineFeedback
        className="min-w-0 flex-1"
        feedback={{ id: 0, tone: 'error', message: PROMPT_RECORD_COPY.loadError }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="prompt-record-retry"
        onClick={onRetry}
      >
        {PROMPT_RECORD_COPY.retry}
      </Button>
    </div>
  );
}

/** Terminal states carry no text, no sections and no retry. */
function PromptRecordState({
  record,
}: {
  record: Extract<PromptRecordView, { kind: 'not_found' | 'not_delivered' | 'not_captured' }>;
}) {
  const { title, body, meta } =
    record.kind === 'not_found'
      ? { title: PROMPT_RECORD_COPY.notFoundTitle, body: PROMPT_RECORD_COPY.notFoundBody, meta: [] }
      : record.kind === 'not_delivered'
        ? {
            title: PROMPT_RECORD_COPY.notDeliveredTitle,
            body: PROMPT_RECORD_COPY.notDeliveredBody,
            meta: [sentLabel(record.messageCreatedAt)],
          }
        : {
            title: PROMPT_RECORD_COPY.notCapturedTitle,
            body: PROMPT_RECORD_COPY.notCapturedBody,
            // No capture verb here: this state's whole point is that nothing was captured.
            meta: [deliveryProvenanceWithTime(record.delivery), sentLabel(record.messageCreatedAt)],
          };

  return (
    <div data-testid="prompt-record-state" data-state={record.kind} className="px-4 py-3">
      <p className="text-sm font-bold text-chatroom-text-primary">{title}</p>
      <p className="mt-1 text-sm text-chatroom-text-muted">{body}</p>
      {meta.length > 0 && (
        <div className="mt-2 flex flex-col gap-0.5 font-mono text-[10px] leading-4 text-chatroom-text-muted">
          {meta.map((line) => (
            <p key={line} data-testid="prompt-record-state-meta">
              {line}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
