'use client';

import type { DocumentVersionEntry } from './documentPresentation';
import { DOCUMENT_VERSION_CHIP } from './documentStyles';
import { formatTimestamp } from '../../utils/chatroomTimestamp';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface DocumentVersionPickerProps {
  versions: DocumentVersionEntry[] | undefined;
  displayVersion: number;
  onSelect: (version: number) => void;
  disabled?: boolean;
}

export function DocumentVersionPicker({
  versions,
  displayVersion,
  onSelect,
  disabled,
}: DocumentVersionPickerProps) {
  if (versions === undefined) {
    return (
      <div className="h-7 w-28 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
    );
  }
  if (versions.length <= 1) {
    return (
      <span data-testid="document-version-static" className={DOCUMENT_VERSION_CHIP}>
        v{displayVersion} (latest)
      </span>
    );
  }
  return (
    <Select
      value={String(displayVersion)}
      onValueChange={(value) => onSelect(Number(value))}
      disabled={disabled}
    >
      <SelectTrigger
        size="sm"
        aria-label="Document version"
        data-testid="document-version-trigger"
        className="h-7 gap-1 border-chatroom-border px-2 font-mono text-[10px] tabular-nums text-chatroom-text-secondary focus-visible:ring-2 focus-visible:ring-chatroom-accent"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {versions.map((version) => (
          <SelectItem key={version._id} value={String(version.version)}>
            {`v${version.version}${version.isLatest ? ' (latest)' : ''} — ${formatTimestamp(version.createdAt)}`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
