'use client';

import { Check, ChevronDown, Clock, MinusCircle, XCircle, type LucideIcon } from 'lucide-react';
import { memo, useState } from 'react';

import type { CommitStatusSummary } from '../types/git';
import {
  SUCCESS_PREVIEW_COUNT,
  classifyCheckRun,
  getCheckStatusLabel,
  getCheckSummarySegments,
  groupCheckRuns,
  type CheckBucket,
  type CheckRun,
  type CheckSummarySegment,
} from '../utils/statusChecks';

import { cn } from '@/lib/utils';

export interface StatusChecksSectionProps {
  /** Head-commit summary. Null renders the skeleton while `loading`, otherwise nothing. */
  status: CommitStatusSummary | null;
  /** True while the workspace git state request is in flight. */
  loading?: boolean;
}

const BUCKET_TONE_CLASS: Record<CheckBucket, string> = {
  failure: 'text-chatroom-status-error',
  pending: 'text-chatroom-status-warning',
  skipped: 'text-chatroom-text-muted',
  success: 'text-chatroom-status-success',
};

const ROW_ICON: Record<CheckBucket, LucideIcon> = {
  failure: XCircle,
  pending: Clock,
  skipped: MinusCircle,
  success: Check,
};

const SECTION_CLASS = 'flex flex-col border-t-2 border-chatroom-border-strong pt-2';

function CheckRunRow({ run, bucket }: { run: CheckRun; bucket: CheckBucket }) {
  const Icon = ROW_ICON[bucket];
  return (
    <li
      data-testid="status-check-row"
      data-bucket={bucket}
      className="flex min-h-[24px] items-center gap-2 px-3 py-1"
    >
      <Icon size={12} aria-hidden className={cn('shrink-0', BUCKET_TONE_CLASS[bucket])} />
      <span
        title={run.name}
        className="min-w-0 flex-1 break-words text-[11px] leading-[14px] line-clamp-2 text-chatroom-text-primary"
      >
        {run.name}
      </span>
      {bucket !== 'success' ? (
        <span
          className={cn('shrink-0 font-mono text-[10px] leading-none', BUCKET_TONE_CLASS[bucket])}
        >
          {getCheckStatusLabel(run)}
        </span>
      ) : null}
    </li>
  );
}

function CheckRunList({ runs }: { runs: CheckRun[] }) {
  if (runs.length === 0) return null;
  return (
    <ul className="flex flex-col">
      {runs.map((run, index) => {
        const bucket = classifyCheckRun(run);
        return <CheckRunRow key={`${bucket}-${index}`} run={run} bucket={bucket} />;
      })}
    </ul>
  );
}

function StatusChecksSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading status checks"
      aria-busy="true"
      data-testid="status-checks-section"
      className={SECTION_CLASS}
    >
      <div aria-hidden="true" className="flex flex-col">
        <div className="flex items-center justify-between gap-2 px-3 py-1.5">
          <span className="shrink-0 text-[10px] font-bold uppercase leading-none tracking-wider text-chatroom-text-muted">
            Checks
          </span>
          <span className="h-[10px] w-20 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
        </div>
        <div className="flex min-h-[24px] items-center gap-2 px-3 py-1">
          <span className="h-3 w-3 shrink-0 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
          <span className="h-[10px] w-[60%] bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none [animation-delay:150ms]" />
        </div>
        <div className="flex min-h-[24px] items-center gap-2 px-3 py-1">
          <span className="h-3 w-3 shrink-0 bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none" />
          <span className="h-[10px] w-[40%] bg-chatroom-text-muted/30 animate-pulse motion-reduce:animate-none [animation-delay:150ms]" />
        </div>
      </div>
    </div>
  );
}

function StatusChecksHeader({ segments }: { segments: CheckSummarySegment[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5">
      <span className="shrink-0 text-[10px] font-bold uppercase leading-none tracking-wider text-chatroom-text-muted">
        Checks
      </span>
      {segments.length > 0 ? (
        <span
          data-testid="status-checks-summary"
          className="ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-1.5"
        >
          {segments.map((segment) => (
            <span
              key={segment.tone}
              className={cn(
                'shrink-0 font-mono text-[10px] font-bold leading-none',
                BUCKET_TONE_CLASS[segment.tone]
              )}
            >
              {segment.text}
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );
}

function SuccessToggle({
  showAll,
  hiddenCount,
  onToggle,
}: {
  showAll: boolean;
  hiddenCount: number;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-testid="status-checks-success-toggle"
      aria-expanded={showAll}
      onClick={onToggle}
      className="flex min-h-[32px] w-full items-center gap-1 px-3 py-2 text-left text-[10px] font-bold uppercase leading-none tracking-wider text-chatroom-status-success hover:bg-chatroom-bg-hover/50 focus-visible:bg-chatroom-bg-hover focus-visible:outline-none"
    >
      <ChevronDown
        size={12}
        aria-hidden
        className={cn('shrink-0 transition-transform', showAll && 'rotate-180')}
      />
      {showAll ? 'Show fewer' : `Show ${hiddenCount} more succeeded`}
    </button>
  );
}

function StatusChecksSuccessList({
  visibleSuccesses,
  showDivider,
  hiddenSuccessCount,
  showAllSuccesses,
  onToggle,
}: {
  visibleSuccesses: CheckRun[];
  showDivider: boolean;
  hiddenSuccessCount: number;
  showAllSuccesses: boolean;
  onToggle: () => void;
}) {
  if (visibleSuccesses.length === 0) return null;
  return (
    <>
      {showDivider ? (
        <div aria-hidden="true" className="my-1 border-t border-chatroom-border" />
      ) : null}
      <CheckRunList runs={visibleSuccesses} />
      {hiddenSuccessCount > 0 ? (
        <SuccessToggle
          showAll={showAllSuccesses}
          hiddenCount={hiddenSuccessCount}
          onToggle={onToggle}
        />
      ) : null}
    </>
  );
}

function StatusChecksContent({ status }: { status: CommitStatusSummary }) {
  const [showAllSuccesses, setShowAllSuccesses] = useState(false);
  const grouped = groupCheckRuns(status.checkRuns);
  const segments = getCheckSummarySegments(grouped);
  const visibleSuccesses = showAllSuccesses
    ? grouped.successes
    : grouped.successes.slice(0, SUCCESS_PREVIEW_COUNT);
  const hiddenSuccessCount = Math.max(0, grouped.successes.length - SUCCESS_PREVIEW_COUNT);
  const actionableRuns = [...grouped.failures, ...grouped.pending, ...grouped.skipped];

  return (
    <section data-testid="status-checks-section" className={SECTION_CLASS}>
      <StatusChecksHeader segments={segments} />
      {status.checkRuns.length === 0 ? (
        <p className="px-3 py-1 text-[11px] leading-[14px] text-chatroom-text-muted">
          No check runs reported
        </p>
      ) : (
        <>
          <CheckRunList runs={actionableRuns} />
          <StatusChecksSuccessList
            visibleSuccesses={visibleSuccesses}
            showDivider={actionableRuns.length > 0}
            hiddenSuccessCount={hiddenSuccessCount}
            showAllSuccesses={showAllSuccesses}
            onToggle={() => setShowAllSuccesses((previous) => !previous)}
          />
        </>
      )}
    </section>
  );
}

export const StatusChecksSection = memo(function StatusChecksSection({
  status,
  loading = false,
}: StatusChecksSectionProps) {
  if (loading) return <StatusChecksSkeleton />;
  if (status === null) return null;
  return <StatusChecksContent status={status} />;
});
