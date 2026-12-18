'use client';

import { AlertTriangle, GitBranch } from 'lucide-react';
import { memo, useMemo, type ReactNode } from 'react';

import { SeverityChip } from './SeverityChip';
import { TimelineMarkdownBody } from './TimelineMarkdownBody';
import {
  hasUserReplySection,
  parseUserReply,
  type UserReplyItem,
  type UserReplySection,
} from '../../utils/parseUserReply';
import { prepareHandoffSectionMarkdown } from '../../utils/prepareHandoffSectionMarkdown';
import { messageFeedProseClassNames } from '../markdown-utils';

import { cn } from '@/lib/utils';
import { chatroomSectionHeaderClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

const SECTION = 'border border-chatroom-border';
const SECTION_HEADER =
  'flex items-center gap-1.5 border-b border-chatroom-border bg-chatroom-bg-tertiary px-3 py-2';
const SECTION_LABEL = `min-w-0 ${chatroomSectionHeaderClassName}`;
const SECTION_BODY = 'px-3 py-2';
const BULLET_LIST = 'space-y-1.5';
const BULLET_ROW = 'flex items-start';
const BULLET_TEXT =
  messageFeedProseClassNames + ' min-w-0 flex-1 text-[13px] leading-5 [&_p]:my-0 [&_p]:leading-5';
const CITATIONS =
  'flex flex-col gap-0.5 pt-1 font-mono text-[10px] leading-4 ' +
  'text-chatroom-text-muted [overflow-wrap:anywhere]';

export interface UserReplyViewProps {
  content: string;
}

function PanelHeader({
  label,
  tone,
  icon,
}: {
  label: string;
  tone: 'info' | 'warning';
  icon: ReactNode;
}) {
  return (
    <header className={SECTION_HEADER}>
      {icon}
      <h2
        className={cn(
          SECTION_LABEL,
          tone === 'info' ? 'text-chatroom-status-info' : 'text-chatroom-status-warning'
        )}
      >
        {label}
      </h2>
    </header>
  );
}

function ReplyBullet({ item }: { item: UserReplyItem }) {
  return (
    <li data-severity={item.severity ?? 'none'} className={BULLET_ROW}>
      {item.severity ? <SeverityChip severity={item.severity} className="mt-0.5" /> : null}
      <div className="min-w-0 flex-1">
        <TimelineMarkdownBody
          className={BULLET_TEXT}
          content={prepareHandoffSectionMarkdown(item.text)}
        />
      </div>
    </li>
  );
}

function PanelBody({ section }: { section: UserReplySection }) {
  return (
    <div className={SECTION_BODY}>
      {section.prose ? (
        <div className="mb-1.5">
          <TimelineMarkdownBody content={prepareHandoffSectionMarkdown(section.prose)} />
        </div>
      ) : null}
      {section.items.length > 0 ? (
        <ul className={BULLET_LIST}>
          {section.items.map((item, index) => (
            <ReplyBullet key={`${item.severity ?? 'none'}-${index}`} item={item} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function UserReplyPanel({
  testId,
  label,
  tone,
  icon,
  section,
}: {
  testId: string;
  label: string;
  tone: 'info' | 'warning';
  icon: ReactNode;
  section: UserReplySection;
}) {
  if (!hasUserReplySection(section)) return null;

  return (
    <section data-testid={testId} className={SECTION}>
      <PanelHeader label={label} tone={tone} icon={icon} />
      <PanelBody section={section} />
    </section>
  );
}

export const UserReplyView = memo(function UserReplyView({ content }: UserReplyViewProps) {
  const parsed = useMemo(() => parseUserReply(content), [content]);
  return (
    <div data-testid="user-reply-view" className="space-y-2">
      {parsed.outcome ? (
        <div data-testid="user-reply-outcome">
          <TimelineMarkdownBody content={prepareHandoffSectionMarkdown(parsed.outcome)} />
        </div>
      ) : null}
      <UserReplyPanel
        testId="user-reply-decisions"
        label="Decisions"
        tone="info"
        icon={
          <GitBranch size={14} className="shrink-0 text-chatroom-status-info" aria-hidden="true" />
        }
        section={parsed.decisions}
      />
      <UserReplyPanel
        testId="user-reply-risks"
        label="Risks"
        tone="warning"
        icon={
          <AlertTriangle
            size={14}
            className="shrink-0 text-chatroom-status-warning"
            aria-hidden="true"
          />
        }
        section={parsed.risks}
      />
      {parsed.citations.length > 0 ? (
        <div data-testid="user-reply-citations" className={CITATIONS}>
          {parsed.citations.map((citation, index) => (
            <span key={`${index}-${citation}`}>{citation}</span>
          ))}
        </div>
      ) : null}
    </div>
  );
});
