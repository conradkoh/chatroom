'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import {
  codeSketchContentChars,
  codeSketchFiles,
  type CodeSketchFile,
} from '@workspace/shared/domain/codesketch';
import { useSessionQuery } from 'convex-helpers/react/sessions';
import { FileCode2 } from 'lucide-react';
import { useState } from 'react';

import { codeSketchChipLabel, CodeSketchPreviewDialog } from './CodeSketchPreviewDialog';
import { AttachmentChipShell } from '../shared/AttachmentChipShell';

import { describeError } from '@/lib/errors';

type AttachedCodeSketchChipProps =
  | {
      mode: 'editable';
      name: string;
      /** Draft id to load files from when the preview opens. */
      draftId?: Id<'chatroom_codesketchDrafts'>;
      files?: readonly CodeSketchFile[];
      fileCount?: number;
      contentChars?: number;
      onRemove: () => void;
    }
  | {
      mode: 'view';
      name: string;
      files?: readonly CodeSketchFile[];
      fileCount?: number;
      contentChars?: number;
    };

// fallow-ignore-next-line complexity
export function AttachedCodeSketchChip(props: AttachedCodeSketchChipProps) {
  const [isOpen, setIsOpen] = useState(false);
  const files = props.files ?? [];
  const fileCount = props.fileCount ?? files.length;
  const contentChars = props.contentChars ?? codeSketchContentChars(files);
  const displayText = codeSketchChipLabel(props.name, fileCount, contentChars);
  const draftId = props.mode === 'editable' ? props.draftId : undefined;

  return (
    <>
      <AttachmentChipShell
        ariaLabel="View attached codesketch"
        icon={<FileCode2 size={12} className="text-chatroom-text-muted flex-shrink-0" />}
        displayText={displayText}
        firstLine={displayText}
        mode={props.mode}
        onOpen={() => setIsOpen(true)}
        onRemove={props.mode === 'editable' ? props.onRemove : undefined}
      />
      {isOpen ? (
        <AttachedCodeSketchPreview
          name={props.name}
          files={props.files}
          fileCount={props.fileCount}
          draftId={draftId}
          onClose={() => setIsOpen(false)}
        />
      ) : null}
    </>
  );
}

/** Pick the preview source: inline files, a draft fetch, or an error. */
// fallow-ignore-next-line complexity
function AttachedCodeSketchPreview({
  name,
  files,
  fileCount,
  draftId,
  onClose,
}: {
  name: string;
  files?: readonly CodeSketchFile[];
  fileCount?: number;
  draftId?: Id<'chatroom_codesketchDrafts'>;
  onClose: () => void;
}) {
  if (files !== undefined) {
    return <CodeSketchPreviewDialog open onClose={onClose} name={name} files={files} />;
  }
  if (draftId !== undefined) {
    return <DraftCodeSketchPreviewDialog draftId={draftId} name={name} onClose={onClose} />;
  }
  if ((fileCount ?? 0) > 0) {
    return (
      <CodeSketchPreviewDialog
        open
        onClose={onClose}
        name={name}
        files={[]}
        loadState="error"
        loadError="Could not load this codesketch preview."
      />
    );
  }
  return <CodeSketchPreviewDialog open onClose={onClose} name={name} files={[]} />;
}

/**
 * Loads the attached draft's files when the editable preview opens.
 * Mounted only while open, so the query runs only on demand.
 */
function DraftCodeSketchPreviewDialog({
  draftId,
  name,
  onClose,
}: {
  draftId: Id<'chatroom_codesketchDrafts'>;
  name: string;
  onClose: () => void;
}) {
  let draft: ReturnType<typeof useSessionQuery<typeof api.codesketches.getDraft>> | undefined;
  let queryError: unknown = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    draft = useSessionQuery(api.codesketches.getDraft, {
      draftId,
    });
  } catch (error) {
    queryError = error;
  }

  const preview = draftPreviewState(draft, queryError);
  return (
    <CodeSketchPreviewDialog
      open
      onClose={onClose}
      name={name}
      files={preview.files}
      loadState={preview.loadState}
      loadError={preview.loadError}
    />
  );
}

type DraftPreviewState = {
  files: CodeSketchFile[];
  loadState: 'ready' | 'loading' | 'error';
  loadError: string | null;
};

function draftPreviewState(
  draft: ReturnType<typeof useSessionQuery<typeof api.codesketches.getDraft>> | undefined,
  queryError: unknown
): DraftPreviewState {
  if (queryError) {
    return {
      files: [],
      loadState: 'error',
      loadError: describeError(queryError, { fallback: 'Could not load this codesketch.' }).message,
    };
  }
  if (!draft) return { files: [], loadState: 'loading', loadError: null };
  return { files: codeSketchFiles(draft.entries), loadState: 'ready', loadError: null };
}
