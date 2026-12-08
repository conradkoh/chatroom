'use client';

import { useState, useCallback } from 'react';

import {
  saveTextFile,
  messageExportFilename,
  buildMessageMarkdownDownload,
  exportMessageAsDocx,
  exportMessageAsPdf,
  getDownloadFormat,
} from '../../lib/messageExport';
import type { Message } from '../../types/message';
import { DOWNLOAD_TRIGGER_CLASSES, DownloadFormatPicker } from '../download/DownloadFormatPicker';

import { InlineFeedback } from '@/components/inline-feedback';
import { useFeedback } from '@/hooks/useFeedback';

interface MessageDownloadMenuProps {
  message: Message;
  /** When set, export uses this content instead of message.content. */
  contentOverride?: string;
}

/** The export row currently running. `null` when idle. */
type BusyAction = 'docx' | 'pdf';

export function MessageDownloadMenu({ message, contentOverride }: MessageDownloadMenuProps) {
  const [open, setOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const { feedback, error: showError, clear: clearFeedback } = useFeedback();

  const exportMessage =
    contentOverride != null ? { ...message, content: contentOverride } : message;

  const handleMarkdown = useCallback(async () => {
    clearFeedback();
    await saveTextFile(
      messageExportFilename(exportMessage, 'md'),
      buildMessageMarkdownDownload(exportMessage),
      'text/markdown',
      ['.md']
    );
    setOpen(false);
  }, [exportMessage, clearFeedback]);

  const handleDocx = useCallback(async () => {
    clearFeedback();
    setBusyAction('docx');
    try {
      await exportMessageAsDocx(exportMessage);
    } catch (error) {
      console.error('[MessageDownloadMenu] DOCX export failed', error);
      showError(getDownloadFormat('docx').failureMessage);
    } finally {
      setBusyAction(null);
      setOpen(false);
    }
  }, [exportMessage, clearFeedback, showError]);

  const handlePdf = useCallback(async () => {
    clearFeedback();
    setBusyAction('pdf');
    try {
      await exportMessageAsPdf(exportMessage);
    } catch (error) {
      console.error('[MessageDownloadMenu] PDF export failed', error);
      showError(getDownloadFormat('pdf').failureMessage);
    } finally {
      setBusyAction(null);
      setOpen(false);
    }
  }, [exportMessage, clearFeedback, showError]);

  const handlers = { md: handleMarkdown, docx: handleDocx, pdf: handlePdf } as const;

  return (
    <>
      <DownloadFormatPicker
        open={open}
        onOpenChange={setOpen}
        title="Download message"
        triggerLabel="Download message"
        triggerClassName={DOWNLOAD_TRIGGER_CLASSES}
        busyAction={busyAction}
        onSelect={(format) => handlers[format]()}
      />
      {/* Outside the picker on purpose: the menu closes after every action, including a failed one,
          and the failure must stay visible next to the trigger until the next action clears it. */}
      <InlineFeedback feedback={feedback} variant="text" data-testid="message-download-feedback" />
    </>
  );
}
