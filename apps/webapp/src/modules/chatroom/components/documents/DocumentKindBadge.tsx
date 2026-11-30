'use client';

import { FileText } from 'lucide-react';

import { documentKindLabel } from './documentPresentation';
import { BADGE_BASE, ICON_SIZE } from '../timeline/timelineRowStyles';

import { cn } from '@/lib/utils';

export function DocumentKindBadge({ kind, className }: { kind?: string; className?: string }) {
  const label = documentKindLabel(kind);
  return (
    <span
      data-testid="document-kind-badge"
      data-kind={kind ?? 'document'}
      title={`Document kind: ${label}`}
      className={cn(
        BADGE_BASE,
        'bg-chatroom-text-muted/15 text-chatroom-text-secondary',
        className
      )}
    >
      <FileText size={ICON_SIZE} aria-hidden="true" className="flex-shrink-0" />
      {label}
    </span>
  );
}
