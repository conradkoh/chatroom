'use client';

import type { InlineChatroomRename } from './useInlineChatroomRename';
import { normalizePastedChatroomName } from '../utils/normalizeChatroomName';

import { InlineEditableTitleEditing } from '@/components/inline-editable-title/InlineEditableTitleEditing';

/**
 * The one inline rename editor for both sidebar row surfaces. It renders the
 * shared title editor inside a propagation-stopping wrapper, so editor clicks
 * and keys never select the row. Each row passes its own input class and
 * whether it shows a branch line; the markup and behaviour stay identical.
 */
export function InlineChatroomRenameEditor({
  rename,
  inputClassName,
  hasBranchLine,
}: {
  rename: InlineChatroomRename;
  inputClassName: string;
  hasBranchLine: boolean;
}) {
  return (
    <div
      ref={rename.editorRef}
      className={`flex min-w-0 flex-1 items-center ${hasBranchLine ? 'h-7' : 'h-4'}`}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <InlineEditableTitleEditing
        editedValue={rename.editedName}
        onEditedValueChange={rename.setEditedName}
        onCancel={rename.cancel}
        onSave={() => void rename.save()}
        isPending={rename.isPending}
        maxLength={100}
        placeholder="Enter name..."
        saveButtonTitle="Save name"
        cancelButtonTitle="Cancel"
        inputAriaLabel="Chatroom name"
        containerClassName="min-w-0 flex-1 gap-1.5"
        inputClassName={inputClassName}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text');
          if (!pasted.includes('/') && !pasted.includes('\\')) return;
          event.preventDefault();
          rename.setEditedName(normalizePastedChatroomName(pasted));
        }}
      />
    </div>
  );
}
