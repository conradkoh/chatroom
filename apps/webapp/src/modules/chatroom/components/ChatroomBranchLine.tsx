'use client';

import { GitBranch } from 'lucide-react';

import {
  EPHEMERAL_BRANCH_ICON_SIZE,
  EPHEMERAL_BRANCH_LINE_CLASSES,
  EPHEMERAL_BRANCH_TEXT_CLASSES,
} from './ephemeral/ephemeralRowState';

export interface ChatroomBranchLineProps {
  /** Formatted label: real branch, `detached HEAD`, `MASKED_BRANCH`, or null. */
  branch: string | null;
  testId: string;
  lineClassName?: string;
  textClassName?: string;
  iconSize?: number;
}

/** The shared passive branch label: no action, no focus stop, hidden from assistive technology. */
export function ChatroomBranchLine({
  branch,
  testId,
  lineClassName = EPHEMERAL_BRANCH_LINE_CLASSES,
  textClassName = EPHEMERAL_BRANCH_TEXT_CLASSES,
  iconSize = EPHEMERAL_BRANCH_ICON_SIZE,
}: ChatroomBranchLineProps) {
  if (branch === null) return null;
  return (
    <span aria-hidden="true" className={lineClassName}>
      <GitBranch size={iconSize} aria-hidden className="shrink-0 text-chatroom-text-muted" />
      <span data-testid={testId} className={textClassName}>
        {branch}
      </span>
    </span>
  );
}
