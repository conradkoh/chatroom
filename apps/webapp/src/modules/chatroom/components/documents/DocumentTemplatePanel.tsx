'use client';

import {
  documentKindLabel,
  isBlankDocumentTemplate,
  type DocumentTemplateState,
} from './documentPresentation';
import {
  DOCUMENT_BODY_REGION,
  DOCUMENT_META_LABEL,
  DOCUMENT_NOTICE_ACTION,
  DOCUMENT_RETRY_CONTROL,
  DOCUMENT_TEMPLATE_PROVENANCE,
} from './documentStyles';
import { DocumentTemplateBody } from './DocumentTemplateBody';
import { RICH_TEXT_BODY_LABELS } from '../../utils/richTextBodyLabels';

import { InlineFeedback } from '@/components/inline-feedback';
import { handleRichTextRegionKeyDown } from '@/components/markdown-editor/richTextInteraction';

export interface DocumentTemplatePanelProps {
  /** The kind `documents.get` resolved — never the entry-point hint (R3). */
  kind: string;
  state: DocumentTemplateState;
  onRetry: () => void;
  onShowDocument: () => void;
}

/**
 * The Template view. The named region renders in every state, so the tab panel always has
 * a stable, padded, focusable reading surface.
 */
// fallow-ignore-next-line complexity
export function DocumentTemplatePanel({
  kind,
  state,
  onRetry,
  onShowDocument,
}: DocumentTemplatePanelProps) {
  const showDocumentAction = (
    <button
      type="button"
      data-testid="document-template-show-document"
      className={DOCUMENT_NOTICE_ACTION}
      onClick={onShowDocument}
    >
      Read the document
    </button>
  );
  const retryAction = (
    <button
      type="button"
      data-testid="document-template-retry"
      className={DOCUMENT_RETRY_CONTROL}
      onClick={onRetry}
    >
      Retry
    </button>
  );

  return (
    <div
      role="region"
      aria-label={RICH_TEXT_BODY_LABELS.documentTemplate}
      tabIndex={0}
      onKeyDown={handleRichTextRegionKeyDown}
      data-testid="document-template-panel"
      className={DOCUMENT_BODY_REGION}
    >
      {state.status === 'loading' && (
        <div role="status" aria-label="Loading template" aria-busy="true">
          <div aria-hidden="true" className="space-y-3">
            <div className="h-3 w-40 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
            {[88, 76, 92, 64, 80].map((width, index) => (
              <div
                key={width}
                className="h-3 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none"
                style={{ width: `${width}%`, animationDelay: `${index * 150}ms` }}
              />
            ))}
          </div>
        </div>
      )}
      {state.status === 'unsupported' && (
        <div className="flex flex-wrap items-start gap-2">
          <InlineFeedback
            feedback={{
              id: 1,
              tone: 'warning',
              title: 'No template for this kind',
              message: `This app version has no template for the ${kind} kind. The document is still readable.`,
            }}
            className="min-w-0 flex-1"
          />
          <div className="flex shrink-0 items-center gap-2">{showDocumentAction}</div>
        </div>
      )}
      {state.status === 'error' && (
        <div className="flex flex-wrap items-start gap-2">
          <InlineFeedback
            feedback={{
              id: 1,
              tone: 'error',
              title: 'Template could not be loaded',
              message: `The template for the ${kind} kind could not be read. Try again, or read the document.`,
            }}
            className="min-w-0 flex-1"
          />
          <div className="flex shrink-0 items-center gap-2">
            {retryAction}
            {showDocumentAction}
          </div>
        </div>
      )}
      {state.status === 'ready' && isBlankDocumentTemplate(state) && (
        <div className="flex flex-wrap items-start gap-2">
          <InlineFeedback
            feedback={{
              id: 1,
              tone: 'error',
              title: 'Template unavailable',
              message: `This app version returned no template text for the ${kind} kind. The document is still readable.`,
            }}
            className="min-w-0 flex-1"
          />
          <div className="flex shrink-0 items-center gap-2">
            {retryAction}
            {showDocumentAction}
          </div>
        </div>
      )}
      {state.status === 'ready' && !isBlankDocumentTemplate(state) && (
        <>
          <div className={DOCUMENT_TEMPLATE_PROVENANCE} data-testid="document-template-provenance">
            <p className={DOCUMENT_META_LABEL}>{`Template · ${documentKindLabel(state.kind)}`}</p>
            <p className="mt-1 text-xs leading-relaxed text-chatroom-text-muted">
              {`This is the current ${state.kind} template shipped with this version of the app. ` +
                'The template used when this document was created was not recorded, so it may differ.'}
            </p>
            {state.shape === 'guidance' && (
              <p className="mt-1 text-xs leading-relaxed text-chatroom-text-muted">
                {`The ${state.kind} kind has no prescribed body skeleton. The guidance below is the complete authoring contract.`}
              </p>
            )}
          </div>
          <DocumentTemplateBody text={state.text} />
        </>
      )}
    </div>
  );
}
