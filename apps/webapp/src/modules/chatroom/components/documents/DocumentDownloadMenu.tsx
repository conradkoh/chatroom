'use client';

import { useState, useCallback } from 'react';

import {
  saveTextFile,
  documentExportFilename,
  buildDocumentMarkdownDownload,
  exportMarkdownAsDocx,
  exportMarkdownAsPdf,
  getDownloadFormat,
} from '../../lib/messageExport';
import type { DocumentDownloadSource } from '../../lib/messageExport';
import { DOWNLOAD_TRIGGER_CLASSES, DownloadFormatPicker } from '../download/DownloadFormatPicker';

import { InlineFeedback } from '@/components/inline-feedback';
import { useFeedback } from '@/hooks/useFeedback';
import { cn } from '@/lib/utils';

export interface DocumentDownloadMenuProps {
  /** The artifact id of the displayed version, so the citation matches DocumentCitation. */
  documentId: string;
  version: number;
  kind?: string | undefined;
  label: string;
  content: string;
  /** The displayed version's own timestamp. */
  timestamp: number;
}

/** The export row currently running. `null` when idle. */
type BusyAction = 'docx' | 'pdf';

type DownloadFormatKey = 'md' | 'docx' | 'pdf';

/**
 * The document viewer's download control. It exports the version on screen, through the
 * same three formats, save helpers and inline-failure rule as the handoff footer.
 */
export function DocumentDownloadMenu({
  documentId,
  version,
  kind,
  label,
  content,
  timestamp,
}: DocumentDownloadMenuProps) {
  const [open, setOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const { feedback, error: showError, clear: clearFeedback } = useFeedback();

  const handleMarkdown = useCallback(async () => {
    clearFeedback();
    const source: DocumentDownloadSource = {
      documentId,
      version,
      kind,
      content,
      createdAt: timestamp,
    };
    try {
      await saveTextFile(
        documentExportFilename(kind, version, 'md'),
        buildDocumentMarkdownDownload(source),
        'text/markdown',
        ['.md']
      );
    } catch (error) {
      console.error('[DocumentDownloadMenu] MD export failed', error);
      showError(getDownloadFormat('md').failureMessage);
    } finally {
      setOpen(false);
    }
  }, [clearFeedback, content, documentId, kind, showError, timestamp, version]);

  const handleDocx = useCallback(async () => {
    clearFeedback();
    setBusyAction('docx');
    try {
      await exportMarkdownAsDocx({
        markdown: content,
        suggestedName: documentExportFilename(kind, version, 'docx'),
        header: { label, timestamp: new Date(timestamp).toLocaleString() },
      });
    } catch (error) {
      console.error('[DocumentDownloadMenu] DOCX export failed', error);
      showError(getDownloadFormat('docx').failureMessage);
    } finally {
      setBusyAction(null);
      setOpen(false);
    }
  }, [clearFeedback, content, kind, label, showError, timestamp, version]);

  const handlePdf = useCallback(async () => {
    clearFeedback();
    setBusyAction('pdf');
    try {
      await exportMarkdownAsPdf({
        markdown: content,
        suggestedName: documentExportFilename(kind, version, 'pdf'),
        header: { label, timestamp: new Date(timestamp).toLocaleString() },
      });
    } catch (error) {
      console.error('[DocumentDownloadMenu] PDF export failed', error);
      showError(getDownloadFormat('pdf').failureMessage);
    } finally {
      setBusyAction(null);
      setOpen(false);
    }
  }, [clearFeedback, content, kind, label, showError, timestamp, version]);

  const handlers: Record<DownloadFormatKey, () => Promise<void>> = {
    md: handleMarkdown,
    docx: handleDocx,
    pdf: handlePdf,
  };

  return (
    <>
      <DownloadFormatPicker
        open={open}
        onOpenChange={setOpen}
        title="Download document"
        triggerLabel="Download document"
        triggerTestId="document-download-trigger"
        triggerClassName={cn(
          DOWNLOAD_TRIGGER_CLASSES,
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-chatroom-accent'
        )}
        busyAction={busyAction}
        onSelect={(format) => handlers[format]()}
      />
      <InlineFeedback
        feedback={feedback}
        variant="text"
        data-testid="document-download-feedback"
        className="basis-full"
      />
    </>
  );
}
