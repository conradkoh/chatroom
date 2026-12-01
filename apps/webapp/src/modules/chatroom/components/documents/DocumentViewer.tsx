'use client';

import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { useRef } from 'react';

import { DocumentReader } from './DocumentReader';
import { DocumentTitleBlock } from './DocumentTitleBlock';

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

/** The dialog host: the timeline opens it; the inline pane uses `DocumentReader` directly. */
export function DocumentViewer({ isOpen, onClose, target }: DocumentViewerProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  if (!isOpen) return null;

  return (
    <FixedModal isOpen={isOpen} onClose={onClose} maxWidth="max-w-3xl" className="sm:h-[80vh]">
      <FixedModalContent>
        <FixedModalHeader onClose={onClose}>
          <DocumentTitleBlock
            kind={target.kind}
            authorRole={target.authorRole}
            label={target.label}
            titleTestId="document-viewer-title"
            headingLevel="h2"
          />
        </FixedModalHeader>
        <FixedModalBody ref={bodyRef} className="overscroll-contain">
          <DocumentReader target={target} scrollRef={bodyRef} />
        </FixedModalBody>
      </FixedModalContent>
    </FixedModal>
  );
}
