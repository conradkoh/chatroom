'use client';

import { DocumentKindBadge } from './DocumentKindBadge';
import { getSenderClasses } from '../timeline/timelineRowStyles';

export interface DocumentTitleBlockProps {
  kind?: string;
  authorRole?: string;
  label: string;
  titleTestId: string;
  headingLevel?: 'h2' | 'h3';
}

/**
 * The document's identity: kind badge, author role and truncated label. Shared by the
 * modal header and the inline Documents detail header so both hosts render the same block.
 */
export function DocumentTitleBlock({
  kind,
  authorRole,
  label,
  titleTestId,
  headingLevel = 'h2',
}: DocumentTitleBlockProps) {
  // A union of literal tag names is assignable to a JSX component; no cast needed.
  const Heading = headingLevel;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <DocumentKindBadge kind={kind} />
        {authorRole && <span className={getSenderClasses(authorRole)}>{authorRole}</span>}
      </div>
      <Heading
        data-testid={titleTestId}
        title={label}
        className="truncate text-sm font-bold leading-5 text-chatroom-text-primary"
      >
        {label}
      </Heading>
    </div>
  );
}
