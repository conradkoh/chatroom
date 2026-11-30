'use client';

import { FileText } from 'lucide-react';

import type { DocumentListEntry } from './documentPresentation';
import { DocumentsListSkeleton, DocumentsRow } from './DocumentsListParts';

import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
} from '@/components/ui/fixed-modal';

/** Mirrors the backend `documents.list` cap (`LIST_LIMIT_MAX`). */
export const DOCUMENTS_LIST_LIMIT = 100;

export interface DocumentsListModalProps {
  isOpen: boolean;
  onClose: () => void;
  documents: DocumentListEntry[];
  loading: boolean;
  onOpenDocument: (entry: DocumentListEntry) => void;
}

/**
 * The full documents list of the addressed room. Presentational: the panel owns the
 * query, the loading flag and the viewer, so this modal never reads on its own.
 */
// Three render states (loading, empty, rows) plus the capped footer; one component keeps them together.
// fallow-ignore-next-line complexity
export function DocumentsListModal({
  isOpen,
  onClose,
  documents,
  loading,
  onOpenDocument,
}: DocumentsListModalProps) {
  const capped = documents.length >= DOCUMENTS_LIST_LIMIT;
  const countLabel = loading ? '…' : capped ? `${DOCUMENTS_LIST_LIMIT}+` : String(documents.length);
  return (
    <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-2xl" className="sm:h-[70vh]">
      <FixedModalContent>
        <FixedModalHeader onClose={onClose}>
          <div className="flex min-w-0 items-center gap-2">
            <FileText size={16} aria-hidden="true" className="text-chatroom-text-muted" />
            <FixedModalTitle>Documents ({countLabel})</FixedModalTitle>
          </div>
        </FixedModalHeader>
        <FixedModalBody className="overscroll-contain">
          {loading ? (
            <DocumentsListSkeleton rows={6} />
          ) : documents.length === 0 ? (
            <div
              data-testid="documents-list-empty"
              className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center"
            >
              <FileText
                size={32}
                aria-hidden="true"
                className="text-chatroom-text-muted opacity-40"
              />
              <p className="text-sm text-chatroom-text-muted">No documents in this room yet</p>
              <p className="text-xs text-chatroom-text-muted">
                Published documents appear here, newest first.
              </p>
            </div>
          ) : (
            <>
              {documents.map((entry) => (
                <DocumentsRow
                  key={entry.id}
                  entry={entry}
                  variant="list"
                  onClick={() => onOpenDocument(entry)}
                />
              ))}
              {capped && (
                <p className="px-4 py-2 text-[10px] text-chatroom-text-muted">
                  Showing the 100 most recent documents.
                </p>
              )}
            </>
          )}
        </FixedModalBody>
      </FixedModalContent>
    </FixedModal>
  );
}
