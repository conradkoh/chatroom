'use client';

import { memo } from 'react';

import { HandoffEnvelopeView } from './HandoffEnvelopeView';
import { HandoffReportView } from './HandoffReportView';
import { TimelineMarkdownBody } from './TimelineMarkdownBody';
import { TimelinePlanBody } from './TimelinePlanBody';
import { UserReplyView } from './UserReplyView';
import type { Message } from '../../types/message';
import { getMessageBodyLabel } from '../../utils/messageBodyLabel';
import {
  normalizeChatroomMarkdownContent,
  unwrapMarkdownPresentationFence,
} from '../../utils/normalizeChatroomMarkdownContent';
import { hasHandoffEnvelope } from '../../utils/parseHandoffEnvelope';
import { hasHandoffReport } from '../../utils/parseHandoffReport';

import { RichTextBodyRegion } from '@/components/markdown-editor/components/RichTextBodyRegion';

type TeamMessageBodyView = 'envelope' | 'report' | 'userReply' | 'markdown' | 'plan';

/** Every view except the plan body, which mounts outside the handoff body. */
type HandoffBodyView = Exclude<TeamMessageBodyView, 'plan'>;

function isUserTarget(targetRole?: string): boolean {
  return targetRole?.toLowerCase() === 'user';
}

/** Handoff content shape: envelope first, then report, then a user reply, else plain markdown. */
function selectHandoffView(renderContent: string, targetRole?: string): HandoffBodyView {
  if (hasHandoffEnvelope(renderContent)) return 'envelope';
  if (hasHandoffReport(renderContent)) return 'report';
  if (isUserTarget(targetRole)) return 'userReply';
  return 'markdown';
}

/** Selects the view. Plans render the structured plan body; handoffs select envelope/report, a user reply, or markdown. */
function selectBodyView(message: Message, renderContent: string): TeamMessageBodyView {
  if (message.type === 'plan') return 'plan';
  if (message.type !== 'handoff') return 'markdown';
  return selectHandoffView(renderContent, message.targetRole);
}

/** Handoffs are normalized and unwrapped; every other type renders its stored content. */
function resolveRenderContent(message: Message): string {
  if (message.type !== 'handoff') return message.content;
  return normalizeChatroomMarkdownContent(unwrapMarkdownPresentationFence(message.content));
}

/**
 * Renders one selected handoff body view. Split from the router so each
 * function stays simple.
 */
function HandoffBody({
  view,
  message,
  content,
}: {
  view: HandoffBodyView;
  message: Message;
  content: string;
}) {
  if (view === 'envelope') {
    return <HandoffEnvelopeView content={content} variant="timeline" />;
  }
  if (view === 'report') {
    return (
      <HandoffReportView content={content} variant="timeline" targetRole={message.targetRole} />
    );
  }
  if (view === 'userReply') {
    return <UserReplyView content={content} />;
  }
  return <TimelineMarkdownBody content={content} />;
}

/**
 * Full team-message body: handoff envelope/report view, or plain markdown.
 *
 * Lives in its own component so collapsed rows can skip mounting it entirely —
 * markdown parsing, remark-gfm, and Shiki must not run until the user expands a
 * handoff. The view selection matches the pre-collapse render path exactly.
 */
export const TimelineTeamMessageBody = memo(function TimelineTeamMessageBody({
  message,
}: {
  message: Message;
}) {
  const renderContent = resolveRenderContent(message);
  const view = selectBodyView(message, renderContent);

  const body =
    view === 'plan' ? (
      <TimelinePlanBody message={message} />
    ) : (
      <HandoffBody view={view} message={message} content={renderContent} />
    );

  if (renderContent.trim() === '') return body;

  return (
    <RichTextBodyRegion label={getMessageBodyLabel(message)} inset={false} className="min-w-0">
      {body}
    </RichTextBodyRegion>
  );
});
