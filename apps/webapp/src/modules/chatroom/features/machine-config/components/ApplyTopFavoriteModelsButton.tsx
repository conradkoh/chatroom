'use client';

import { Loader2, Star } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useChatroomWorkspace } from '../../../context/ChatroomWorkspaceContext';
import { useWorkspaceAgentDirectory } from '../../../hooks/useWorkspaceAgentQueries';
import { getCompactModelLabel } from '../../../types/machine';
import {
  useApplyTopFavoriteModels,
  type ApplyTopFavoritesTarget,
} from '../hooks/useApplyTopFavoriteModels';
import {
  describeApplyTopFavoritesResult,
  type ApplyTopFavoritesFeedback,
} from '../lib/topFavoriteModels';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

export type ApplyTopFavoriteModelsButtonProps =
  | {
      /** Settings button. Its outcome renders beneath the button, in the same column. */
      variant: 'labelled';
    }
  | {
      /**
       * Compact sidebar toolbar button. The toolbar row cannot grow, so the outcome goes to the
       * caller, which renders `ApplyTopFavoritesFeedbackLine` below the row.
       */
      variant: 'icon';
      onFeedbackChange: (feedback: ApplyTopFavoritesFeedback | null) => void;
    };

const NO_FAVORITES_REASON =
  "No favourite models for this team on this machine. Star a model in an agent's model picker first.";

const FEEDBACK_BASE_CLASS = 'break-words text-[10px]';

/**
 * Inline outcome of the last apply. `error` is an action failure and uses `role="alert"`.
 * `success` is the persistent restart hint and uses `role="status"`. Renders nothing without an outcome.
 */
export function ApplyTopFavoritesFeedbackLine({
  feedback,
  className,
}: {
  feedback: ApplyTopFavoritesFeedback | null;
  className?: string;
}) {
  if (!feedback) return null;
  const isError = feedback.kind === 'error';
  return (
    <p
      role={isError ? 'alert' : 'status'}
      className={cn(
        FEEDBACK_BASE_CLASS,
        isError ? 'text-chatroom-status-error' : 'text-chatroom-text-muted',
        className
      )}
    >
      {feedback.message}
    </p>
  );
}

/**
 * Applies each role's top favourite model (favourites index 0) for the chatroom's active team,
 * on the active workspace. Reads team + workspace from context so every placement behaves the same.
 */
// fallow-ignore-next-line complexity
export function ApplyTopFavoriteModelsButton(props: ApplyTopFavoriteModelsButtonProps) {
  const { variant } = props;
  const { chatroomId } = useChatroomWorkspace();
  const { workspace, isLoading: isLoadingDirectory } = useWorkspaceAgentDirectory();
  const workspaceId = workspace?._registryId ?? null;

  const target = useMemo<ApplyTopFavoritesTarget | null>(
    () => (workspaceId ? { chatroomId, workspaceId } : null),
    [chatroomId, workspaceId]
  );
  const { topFavorites, isLoading, isApplying, unavailableReason, apply } =
    useApplyTopFavoriteModels(target);

  const disabledReason =
    isLoadingDirectory || isLoading
      ? 'Loading favourite models…'
      : !target
        ? 'No active workspace'
        : unavailableReason
          ? unavailableReason
          : topFavorites.length === 0
            ? NO_FAVORITES_REASON
            : null;
  const disabled = disabledReason !== null || isApplying;
  const plan = topFavorites
    .map(({ role, entry }) => `${role} → ${getCompactModelLabel(entry.model)}`)
    .join(', ');
  const tooltip = disabledReason ?? `Apply top favourite model: ${plan}`;

  const [feedback, setFeedback] = useState<ApplyTopFavoritesFeedback | null>(null);
  const onFeedbackChange = props.variant === 'icon' ? props.onFeedbackChange : undefined;
  // Labelled keeps the outcome locally. Icon hands it to the caller, which renders it below the toolbar row.
  const publishFeedback = (next: ApplyTopFavoritesFeedback | null) => {
    if (onFeedbackChange) onFeedbackChange(next);
    else setFeedback(next);
  };

  // The icon has no room for the labelled variant's visible reason line, so an
  // unavailable plan (including an expected preview limit) is published to the
  // caller's adjacent feedback slot instead of hiding behind a title.
  const inlineAvailability =
    unavailableReason ??
    (!isLoadingDirectory && !isLoading && target && topFavorites.length === 0
      ? NO_FAVORITES_REASON
      : null);
  const lastAvailabilityRef = useRef<string | null>(null);
  // fallow-ignore-next-line complexity
  useEffect(() => {
    if (!onFeedbackChange) return;
    if (lastAvailabilityRef.current === inlineAvailability) return;
    const previous = lastAvailabilityRef.current;
    lastAvailabilityRef.current = inlineAvailability;
    if (inlineAvailability !== null) {
      onFeedbackChange({ kind: 'error', message: inlineAvailability });
    } else if (previous !== null) {
      onFeedbackChange(null);
    }
  }, [inlineAvailability, onFeedbackChange]);

  // fallow-ignore-next-line complexity
  const handleApply = async () => {
    publishFeedback(null); // the next action clears the previous outcome
    try {
      const result = await apply();
      if (!result) return;
      publishFeedback(describeApplyTopFavoritesResult(result));
    } catch (error) {
      // Unexpected mutation failures are reported inline beside the button; the
      // backend already returns expected per-slot failures as a result.
      const message =
        error instanceof Error && error.message ? error.message : 'Failed to apply top favourites';
      publishFeedback({ kind: 'error', message });
    }
  };

  if (variant === 'icon') {
    return (
      <span title={tooltip} className="inline-flex">
        <button
          type="button"
          onClick={handleApply}
          disabled={disabled}
          aria-busy={isApplying}
          aria-label="Apply top favourite models"
          data-testid="apply-top-favorite-models"
          className={cn(
            'w-5 h-5 flex items-center justify-center flex-shrink-0 rounded-none transition-colors disabled:pointer-events-none',
            disabled
              ? 'text-chatroom-text-muted opacity-40'
              : 'enabled:cursor-pointer text-chatroom-status-warning hover:bg-chatroom-status-warning/10'
          )}
        >
          {isApplying ? (
            <Loader2 size={10} className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Star size={10} fill="currentColor" />
          )}
        </button>
      </span>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1 flex-shrink-0">
      <span title={tooltip} className="inline-flex">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleApply}
          disabled={disabled}
          aria-busy={isApplying}
          data-testid="apply-top-favorite-models"
          className={`gap-1.5 ${chatroomLabelClassName}`}
        >
          {isApplying ? (
            <Loader2 size={12} className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Star size={12} />
          )}
          {isApplying ? 'Applying…' : 'Apply top favourites'}
        </Button>
      </span>
      <p className="text-[10px] text-chatroom-text-muted text-right max-w-[16rem]">
        {disabledReason ?? 'Sets each agent to its top favourite model on this machine.'}
      </p>
      <ApplyTopFavoritesFeedbackLine feedback={feedback} className="max-w-[16rem] text-right" />
    </div>
  );
}
