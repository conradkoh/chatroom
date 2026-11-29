'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file

import { Info } from 'lucide-react';

import { featureNoticeCopy, type BreakoutFeatureNoticeKind } from '../lib/breakoutCopy';

import { Button } from '@/components/ui/button';

export interface BreakoutFeatureNoticeProps {
  kind: BreakoutFeatureNoticeKind;
  /** Only the Processes notice offers the parent link. */
  onOpenParent?: () => void;
}

/** A breakout room cannot run commands or agentic queries; point the user at the parent. */
export function BreakoutFeatureNotice({ kind, onOpenParent }: BreakoutFeatureNoticeProps) {
  return (
    <div
      data-testid="breakout-feature-notice"
      data-kind={kind}
      role="status"
      className="m-3 flex flex-wrap items-center gap-2 border border-chatroom-border bg-chatroom-bg-tertiary/40 px-3 py-2 text-xs text-chatroom-text-secondary"
    >
      <Info size={14} aria-hidden className="shrink-0 text-chatroom-status-info" />
      <span className="min-w-0 flex-1">{featureNoticeCopy(kind)}</span>
      {kind === 'processes' && onOpenParent ? (
        <Button type="button" variant="outline" size="xs" onClick={onOpenParent}>
          Open parent
        </Button>
      ) : null}
    </div>
  );
}
