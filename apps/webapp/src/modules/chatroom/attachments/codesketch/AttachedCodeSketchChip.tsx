'use client';

import type { CodeSketchFile } from '@workspace/shared/domain/codesketch';
import { FileCode2 } from 'lucide-react';
import { useState } from 'react';

import { codeSketchChipLabel, CodeSketchPreviewDialog } from './CodeSketchPreviewDialog';

import { AttachmentChipShell } from '../shared/AttachmentChipShell';

type AttachedCodeSketchChipProps =
  | {
      mode: 'editable';
      name: string;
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

export function AttachedCodeSketchChip(props: AttachedCodeSketchChipProps) {
  const [isOpen, setIsOpen] = useState(false);
  const files = props.files ?? [];
  const fileCount = props.fileCount ?? files.length;
  const contentChars =
    props.contentChars ?? files.reduce((sum, f) => sum + f.content.length, 0);
  const displayText = codeSketchChipLabel(props.name, fileCount, contentChars);

  return (
    <>
      <AttachmentChipShell
        ariaLabel="View attached Codesketch"
        icon={<FileCode2 size={12} className="text-chatroom-text-muted flex-shrink-0" />}
        displayText={displayText}
        firstLine={displayText}
        mode={props.mode}
        onOpen={() => setIsOpen(true)}
        onRemove={props.mode === 'editable' ? props.onRemove : undefined}
      />
      {isOpen ? (
        <CodeSketchPreviewDialog
          open={isOpen}
          onClose={() => setIsOpen(false)}
          name={props.name}
          files={files}
        />
      ) : null}
    </>
  );
}
