import { FileText } from 'lucide-react';

import { documentKindLabel } from './documentPresentation';
import { DOCUMENT_CHIP_LABEL, DOCUMENT_META_LABEL, DOCUMENT_VERSION_CHIP } from './documentStyles';
import type { HandoffDocumentCitation } from '../../utils/parseHandoffDocumentCitations';

export interface DocumentCitationChipProps {
  citation: HandoffDocumentCitation;
  /** Called on activation; the parent owns the viewer target. */
  onOpen: () => void;
}

/** The chip label: the cited description, else the kind label, else `Document`. */
export function documentChipLabel(citation: HandoffDocumentCitation): string {
  return (
    citation.description?.trim() || (citation.kind ? documentKindLabel(citation.kind) : 'Document')
  );
}

/** One cited document: kind, label and version, as a single activation target. */
export function DocumentCitationChip({ citation, onOpen }: DocumentCitationChipProps) {
  const label = documentChipLabel(citation);
  return (
    <div className="group inline-flex min-w-0 max-w-full items-center border border-chatroom-border bg-chatroom-bg-tertiary transition-colors hover:border-chatroom-border-strong">
      <button
        type="button"
        data-testid="handoff-document-chip"
        data-document-id={citation.documentId}
        data-document-version={citation.version}
        aria-label={`Preview document: ${label}, version ${citation.version}`}
        title={label}
        onClick={onOpen}
        className="inline-flex min-w-0 items-center gap-1.5 px-2 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent"
      >
        <FileText size={12} aria-hidden="true" className="shrink-0 text-chatroom-text-muted" />
        {citation.kind ? (
          <span className={DOCUMENT_META_LABEL}>{documentKindLabel(citation.kind)}</span>
        ) : null}
        <span className={DOCUMENT_CHIP_LABEL}>{label}</span>
        <span className={DOCUMENT_VERSION_CHIP}>v{citation.version}</span>
      </button>
    </div>
  );
}
