'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import {
  codeSketchCopyName,
  codeSketchEntriesFromFiles,
  type CodeSketchFile,
} from '@workspace/shared/domain/codesketch';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { Copy, Download, FileCode2 } from 'lucide-react';
import { useMemo, useState } from 'react';

import { downloadCodeSketch } from './buildCodeSketchFile';

import { Button } from '@/components/ui/button';
import {
  FixedModal,
  FixedModalBody,
  FixedModalContent,
  FixedModalHeader,
  FixedModalTitle,
} from '@/components/ui/fixed-modal';
import { describeError } from '@/lib/errors';
import { SyntaxHighlighter } from '@/modules/chatroom/workspace/file-renderers/SyntaxHighlighter';

export type CodeSketchPreviewDialogProps = {
  open: boolean;
  onClose: () => void;
  name: string;
  files: readonly CodeSketchFile[];
  /**
   * Fetch state for callers that load files on open (editable composer
   * chips). Inline snapshots are always 'ready' (the default).
   */
  loadState?: 'ready' | 'loading' | 'error';
  loadError?: string | null;
};

export function codeSketchChipLabel(name: string, fileCount: number, contentChars: number): string {
  return `${name} · ${fileCount} ${fileCount === 1 ? 'file' : 'files'} · ${contentChars} chars`;
}

// fallow-ignore-next-line complexity
export function CodeSketchPreviewDialog({
  open,
  onClose,
  name,
  files,
  loadState = 'ready',
  loadError = null,
}: CodeSketchPreviewDialogProps) {
  const createDraft = useSessionMutation(api.codesketches.createDraft);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entries = useMemo(() => codeSketchEntriesFromFiles(files), [files]);
  const effectivePath =
    selectedPath && files.some((f) => f.path === selectedPath)
      ? selectedPath
      : (files[0]?.path ?? null);
  const selectedFile = files.find((f) => f.path === effectivePath) ?? null;
  const hasFiles = files.length > 0;

  if (!open) return null;

  const handleCopy = async () => {
    setCopying(true);
    setError(null);
    try {
      await createDraft({
        name: codeSketchCopyName(name),
        entries: codeSketchEntriesFromFiles(files),
      });
      setCopied(true);
    } catch (e) {
      setError(describeError(e, { fallback: 'Could not copy this codesketch.' }).message);
    } finally {
      setCopying(false);
    }
  };

  const handleDownload = () => {
    setError(null);
    try {
      downloadCodeSketch(name, files);
    } catch (e) {
      setError(describeError(e, { fallback: 'Could not download this codesketch.' }).message);
    }
  };

  return (
    <FixedModal isOpen={open} onClose={onClose} maxWidth="max-w-4xl">
      <FixedModalContent>
        <FixedModalHeader onClose={onClose}>
          <div className="flex items-center gap-2">
            <FileCode2 size={14} className="text-chatroom-text-muted" />
            <FixedModalTitle>{name}</FixedModalTitle>
          </div>
        </FixedModalHeader>
        <FixedModalBody>
          <PreviewBody
            loadState={loadState}
            loadError={loadError}
            hasFiles={hasFiles}
            entries={entries}
            files={files}
            effectivePath={effectivePath}
            selectedFile={selectedFile}
            onSelect={setSelectedPath}
          />
        </FixedModalBody>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t-2 border-chatroom-border px-4 py-3">
          <div className="min-w-0 flex-1">
            {error ? (
              <p role="alert" className="text-xs text-chatroom-status-error">
                {error}
              </p>
            ) : copied ? (
              <p className="text-xs text-chatroom-status-success">A copy is in your drafts.</p>
            ) : null}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            disabled={!hasFiles || copying || copied}
            onClick={handleCopy}
          >
            <Copy size={12} aria-hidden /> {copying ? 'Copying…' : 'Copy to my drafts'}
          </Button>
          <Button size="sm" className="h-9" disabled={!hasFiles} onClick={handleDownload}>
            <Download size={12} aria-hidden /> Download
          </Button>
        </div>
      </FixedModalContent>
    </FixedModal>
  );
}

type PreviewBodyProps = {
  loadState: 'ready' | 'loading' | 'error';
  loadError: string | null;
  hasFiles: boolean;
  entries: ReturnType<typeof codeSketchEntriesFromFiles>;
  files: readonly CodeSketchFile[];
  effectivePath: string | null;
  selectedFile: CodeSketchFile | null;
  onSelect: (path: string) => void;
};

// fallow-ignore-next-line complexity
function PreviewBody({
  loadState,
  loadError,
  hasFiles,
  entries,
  files,
  effectivePath,
  selectedFile,
  onSelect,
}: PreviewBodyProps) {
  if (loadState === 'loading') {
    return (
      <div className="p-4 text-xs text-chatroom-text-muted" aria-label="Loading codesketch files">
        Loading codesketch files…
      </div>
    );
  }
  if (loadState === 'error') {
    return (
      <div className="p-4">
        <p role="alert" className="text-xs text-chatroom-status-error">
          {loadError ?? 'Could not load this codesketch.'}
        </p>
      </div>
    );
  }
  if (!hasFiles) {
    return (
      <div className="p-4 text-xs text-chatroom-text-muted">This codesketch has no files.</div>
    );
  }
  return (
    <div className="flex min-h-0 flex-col lg:flex-row">
      {/* Mobile chip row */}
      <div
        className="flex h-10 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-chatroom-border px-2 lg:hidden"
        role="group"
        aria-label="codesketch files"
      >
        {files.map((f) => (
          <Button
            key={f.path}
            variant={f.path === effectivePath ? 'default' : 'outline'}
            size="xs"
            onClick={() => onSelect(f.path)}
          >
            {f.path}
          </Button>
        ))}
      </div>
      {/* Desktop tree */}
      <div
        className="hidden w-60 shrink-0 overflow-y-auto border-r-2 border-chatroom-border lg:block"
        role="tree"
        aria-label="codesketch files"
      >
        {entries.map((e) => (
          <button
            key={e.path}
            type="button"
            disabled={e.kind === 'folder'}
            onClick={() => e.kind === 'file' && onSelect(e.path)}
            className={
              e.path === effectivePath
                ? 'flex w-full items-center px-2 py-1 text-left text-xs bg-chatroom-bg-hover text-chatroom-text-primary'
                : 'flex w-full items-center px-2 py-1 text-left text-xs text-chatroom-text-secondary'
            }
          >
            <span className="truncate">{e.path}</span>
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {selectedFile ? (
          selectedFile.content.length === 0 ? (
            <p className="text-xs text-chatroom-text-muted">This file is empty.</p>
          ) : (
            <SyntaxHighlighter code={selectedFile.content} path={selectedFile.path} />
          )
        ) : (
          <p className="text-xs text-chatroom-text-muted">This codesketch has no files.</p>
        )}
      </div>
    </div>
  );
}
