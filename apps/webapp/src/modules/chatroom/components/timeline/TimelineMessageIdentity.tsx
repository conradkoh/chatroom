'use client';

import type { DocumentKind } from '@workspace/backend/src/domain/entities/document';
import {
  Anchor,
  ArrowRight,
  ArrowRightLeft,
  Info,
  ListChecks,
  type LucideIcon,
} from 'lucide-react';

import {
  BADGE_BASE,
  getSenderClasses,
  ICON_SIZE,
  TIMELINE_AGENT_DOT,
  TIMELINE_AGENT_HARNESS,
  TIMELINE_AGENT_LINE,
  TIMELINE_AGENT_MODEL,
  TIMELINE_AGENT_PLACEMENT,
  type SenderAgentPlacement,
} from './timelineRowStyles';
import { getSenderAgentLabel, getSenderAgentTitle } from '../../timeline/senderAgentLabel';
import type { SenderAgentSnapshot } from '../../types/message';
import { DocumentKindBadge } from '../documents/DocumentKindBadge';

import { cn } from '@/lib/utils';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

interface BadgeStyle {
  className: string;
  Icon: LucideIcon;
  label: string;
  /** Decorative icons are hidden from assistive tech; the handoff icon is the legacy exception. */
  decorative: boolean;
}

/** One entry per badge-rendering message type. Unknown types fall through to no badge. */
const TYPE_BADGES: Record<string, BadgeStyle> = {
  handoff: {
    className: 'bg-chatroom-status-purple/15 text-chatroom-status-purple',
    Icon: ArrowRightLeft,
    label: 'handoff',
    decorative: false,
  },
  notice: {
    className: 'bg-chatroom-status-info/15 text-chatroom-status-info',
    Icon: Info,
    label: 'notice',
    decorative: true,
  },
  plan: {
    className: 'bg-chatroom-status-success/15 text-chatroom-status-success',
    Icon: ListChecks,
    label: 'plan',
    decorative: true,
  },
  grounding: {
    className: 'bg-chatroom-status-warning/15 text-chatroom-status-warning',
    Icon: Anchor,
    label: 'grounding',
    decorative: true,
  },
};

/** Type badge for handoff, notice, plan, grounding and document messages. Every other message type renders nothing. */
export function TimelineMessageTypeBadge({
  type,
  documentKind,
}: {
  type: string;
  documentKind?: DocumentKind;
}) {
  if (type === 'document') return <DocumentKindBadge kind={documentKind} />;
  const badge = TYPE_BADGES[type];
  if (!badge) return null;
  const { Icon } = badge;
  return (
    <span className={`${BADGE_BASE} ${badge.className}`}>
      <Icon
        size={ICON_SIZE}
        className="flex-shrink-0"
        aria-hidden={badge.decorative ? 'true' : undefined}
      />
      {badge.label}
    </span>
  );
}

/**
 * Sender → target route. Renders the sender and Telegram tag as direct children so they
 * wrap as separate items, and the arrow with the target role as one unbreakable group.
 * The caller's flex wrapper owns layout.
 */
export function TimelineMessageRoute({
  senderRole,
  targetRole,
  sourcePlatform,
}: {
  senderRole: string;
  targetRole?: string;
  sourcePlatform?: string;
}) {
  return (
    <>
      <span className={getSenderClasses(senderRole)}>{senderRole}</span>
      {sourcePlatform === 'telegram' && (
        <span
          className={`inline-flex items-center gap-0.5 px-1 py-0.5 ${chatroomLabelClassName} text-chatroom-text-muted bg-chatroom-bg-tertiary rounded-none`}
        >
          Telegram
        </span>
      )}
      {targetRole && (
        <span className="inline-flex items-center gap-x-1.5 whitespace-nowrap">
          <ArrowRight size={10} className="text-chatroom-text-muted flex-shrink-0" />
          <span className={getSenderClasses(targetRole)}>{targetRole}</span>
        </span>
      )}
    </>
  );
}

/**
 * Harness · model agent line for handoff messages. Renders nothing unless the type is `handoff`
 * and the snapshot normalizes to a usable harness; no placeholder text for legacy rows.
 * Each segment has its own budget from TIMELINE_AGENT_PLACEMENT; the model takes the remainder.
 */
export function TimelineSenderAgentLine({
  type,
  senderAgent,
  placement,
}: {
  type: string;
  senderAgent: SenderAgentSnapshot | undefined;
  placement: SenderAgentPlacement;
}) {
  const label = getSenderAgentLabel(type, senderAgent);
  if (!label) return null;
  const budget = TIMELINE_AGENT_PLACEMENT[placement];
  return (
    <span
      data-testid="timeline-sender-agent"
      data-placement={placement}
      title={getSenderAgentTitle(label)}
      className={cn(TIMELINE_AGENT_LINE, budget.line)}
    >
      <span
        data-testid="timeline-sender-agent-harness"
        className={cn(TIMELINE_AGENT_HARNESS, budget.harness)}
      >
        {label.harness}
      </span>
      {label.model !== undefined && (
        <>
          <span aria-hidden="true" className={TIMELINE_AGENT_DOT}>
            ·
          </span>
          <span
            data-testid="timeline-sender-agent-model"
            className={cn(TIMELINE_AGENT_MODEL, budget.model)}
          >
            {label.model}
          </span>
        </>
      )}
    </span>
  );
}
