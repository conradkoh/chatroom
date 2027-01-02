import { AlertCircle, CircleCheck, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { toSocketFailure } from '../api';
import type {
  ConnectionView,
  ModelRoutingView,
  PrecedenceApplyAck,
  PrecedenceApplyInput,
  PrecedenceSetAck,
  PrecedenceSetInput,
} from '../schemas';
import { ApplyPrecedenceDialog, formatModelCount } from './ApplyPrecedenceDialog';
import type { ApplyPrecedencePlan } from './ApplyPrecedenceDialog';
import { ModelPrecedenceCard } from './ModelPrecedenceCard';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

type Props = {
  models: ModelRoutingView[];
  warning: string | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  isFetching: boolean;
  onRetryModels: () => void;
  filter: string;
  onFilterChange: (value: string) => void;
  connections: ConnectionView[];
  connectionsById: Map<string, ConnectionView>;
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>;
  onApplyPrecedence: (input: PrecedenceApplyInput) => Promise<PrecedenceApplyAck>;
};

function sameOrder(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function computeApplyPlan(
  models: ModelRoutingView[],
  connectionsById: Map<string, ConnectionView>,
  sourceBaseModel: string
): ApplyPrecedencePlan | null {
  const source = models.find((model) => model.baseModel === sourceBaseModel);
  if (!source) return null;
  const sourceIds = source.connectionIds.filter((id) => connectionsById.has(id));
  if (sourceIds.length === 0) return null;
  const otherModels = models.filter((model) => model.baseModel !== sourceBaseModel);
  const changed = otherModels.filter((model) => !sameOrder(model.connectionIds, sourceIds));
  const overwritten = changed.filter((model) => model.connectionIds.length > 0);
  const newlyConfigured = changed.filter((model) => model.connectionIds.length === 0);
  return {
    sourceBaseModel,
    sourceModel: source.model,
    sourceConnectionIds: sourceIds,
    targetBaseModels: changed.map((model) => model.baseModel),
    targetModels: changed.map((model) => model.model),
    overwrittenCount: overwritten.length,
    newlyConfiguredCount: newlyConfigured.length,
    unchangedCount: otherModels.length - changed.length,
    changedCount: changed.length,
  };
}

function allOtherModelsMatch(
  models: ModelRoutingView[],
  source: ModelRoutingView,
  connectionsById: Map<string, ConnectionView>
): boolean {
  const sourceIds = source.connectionIds.filter((id) => connectionsById.has(id));
  const otherModels = models.filter((model) => model.baseModel !== source.baseModel);
  if (otherModels.length === 0) return false;
  return otherModels.every((model) => sameOrder(model.connectionIds, sourceIds));
}

type ApplyFeedback =
  | { kind: 'applying'; sourceModel: string; count: number }
  | { kind: 'success'; sourceModel: string; count: number }
  | {
      kind: 'error';
      sourceModel: string;
      count: number;
      message: string;
      plan: ApplyPrecedencePlan;
    }
  | null;

type ApplyNoticeState = {
  nonce: number;
  sourceModel: string;
  targetBaseModels: Set<string>;
  sourceConnectionIds: string[];
};

function targetsSettled(models: ModelRoutingView[], applyNotice: ApplyNoticeState | null): boolean {
  if (applyNotice === null) return true;
  return [...applyNotice.targetBaseModels].every((baseModel) => {
    const target = models.find((entry) => entry.baseModel === baseModel);
    return target === undefined || sameOrder(target.connectionIds, applyNotice.sourceConnectionIds);
  });
}

export function ModelPrecedencePanel({
  models,
  warning,
  isLoading,
  isError,
  error,
  isFetching,
  onRetryModels,
  filter,
  onFilterChange,
  connections,
  connectionsById,
  onSetPrecedence,
  onApplyPrecedence,
}: Props) {
  const q = filter.trim().toLowerCase();
  const filtered = q ? models.filter((model) => model.model.toLowerCase().includes(q)) : models;

  const [dialogSourceBaseModel, setDialogSourceBaseModel] = useState<string | null>(null);
  const [activeApplyPlan, setActiveApplyPlan] = useState<ApplyPrecedencePlan | null>(null);
  const [applyInProgress, setApplyInProgress] = useState(false);
  const applyInProgressRef = useRef(false);
  const [applyNotice, setApplyNotice] = useState<ApplyNoticeState | null>(null);
  const applyNoticeNonceRef = useRef(0);
  const [applyFeedback, setApplyFeedback] = useState<ApplyFeedback>(null);
  const applyTriggerRef = useRef<HTMLButtonElement | null>(null);
  const headingRefs = useRef(new Map<string, HTMLHeadingElement>());
  const mountedRef = useRef(true);
  const successTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (successTimerRef.current !== null) {
        clearTimeout(successTimerRef.current);
        successTimerRef.current = null;
      }
      if (noticeTimerRef.current !== null) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const dialogPlan =
    dialogSourceBaseModel !== null
      ? computeApplyPlan(models, connectionsById, dialogSourceBaseModel)
      : null;

  const focusAfterApply = (plan: ApplyPrecedencePlan) => {
    const trigger = applyTriggerRef.current;
    if (trigger && trigger.isConnected && !trigger.disabled) {
      trigger.focus();
      return;
    }
    const heading = headingRefs.current.get(plan.sourceBaseModel);
    heading?.focus();
  };

  const focusTriggerAfterCancel = () => {
    const trigger = applyTriggerRef.current;
    window.setTimeout(() => {
      if (trigger && trigger.isConnected) trigger.focus();
    }, 0);
  };

  const openApplyDialog = (sourceModel: ModelRoutingView, trigger: HTMLButtonElement) => {
    if (applyInProgressRef.current) return;
    applyTriggerRef.current = trigger;
    setDialogSourceBaseModel(sourceModel.baseModel);
  };

  const cancelApplyDialog = () => {
    if (applyInProgressRef.current) return;
    setDialogSourceBaseModel(null);
    focusTriggerAfterCancel();
  };

  const runApply = async (plan: ApplyPrecedencePlan) => {
    if (applyInProgressRef.current) return;
    applyInProgressRef.current = true;
    if (successTimerRef.current !== null) {
      clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
    if (noticeTimerRef.current !== null) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setActiveApplyPlan(plan);
    setApplyInProgress(true);
    setApplyNotice(null);
    setApplyFeedback({
      kind: 'applying',
      sourceModel: plan.sourceModel,
      count: plan.changedCount,
    });

    let ack: PrecedenceApplyAck;
    try {
      ack = await onApplyPrecedence({
        sourceBaseModel: plan.sourceBaseModel,
        sourceConnectionIds: plan.sourceConnectionIds,
        targetBaseModels: plan.targetBaseModels,
      });
    } catch (caught) {
      ack = toSocketFailure(caught);
    }

    if (!mountedRef.current) return;
    applyInProgressRef.current = false;
    setApplyInProgress(false);
    setActiveApplyPlan(null);
    setDialogSourceBaseModel(null);

    if (ack.ok) {
      setApplyFeedback({
        kind: 'success',
        sourceModel: plan.sourceModel,
        count: plan.changedCount,
      });
      const nonce = applyNoticeNonceRef.current + 1;
      applyNoticeNonceRef.current = nonce;
      setApplyNotice({
        nonce,
        sourceModel: plan.sourceModel,
        targetBaseModels: new Set(plan.targetBaseModels),
        sourceConnectionIds: plan.sourceConnectionIds,
      });
      successTimerRef.current = setTimeout(() => {
        successTimerRef.current = null;
        if (!mountedRef.current) return;
        setApplyFeedback((prev) => (prev?.kind === 'success' ? null : prev));
      }, 4000);
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null;
        if (!mountedRef.current) return;
        setApplyNotice(null);
      }, 4000);
      window.setTimeout(() => focusAfterApply(plan), 0);
    } else {
      setApplyFeedback({
        kind: 'error',
        sourceModel: plan.sourceModel,
        count: plan.changedCount,
        message: ack.error.message,
        plan,
      });
      window.setTimeout(() => focusAfterApply(plan), 0);
    }
  };

  const handleConfirm = (plan: ApplyPrecedencePlan) => {
    if (plan.changedCount === 0) {
      cancelApplyDialog();
      return;
    }
    void runApply(plan);
  };

  const displayedDialogPlan = activeApplyPlan ?? dialogPlan;
  const settleReady = targetsSettled(models, applyNotice);
  const applyingFeedback =
    applyFeedback?.kind === 'applying'
      ? applyFeedback
      : applyFeedback?.kind === 'success' && !settleReady
        ? applyFeedback
        : null;
  const settledSuccess = applyFeedback?.kind === 'success' && settleReady ? applyFeedback : null;

  return (
    <section className="border border-chatroom-border bg-chatroom-bg-secondary">
      <div className="flex flex-col gap-2 border-b border-chatroom-border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold uppercase tracking-wider">Model precedence</h3>
          <p className="mt-0.5 text-xs text-chatroom-text-muted">
            Highest priority connection first. Changes save immediately.
          </p>
        </div>
        {!isLoading && !isError && models.length > 0 ? (
          <Input
            type="search"
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
            placeholder="Filter models"
            aria-label="Filter models"
            className="h-8 w-full sm:w-60"
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-2 p-3 sm:p-4">
        {isLoading ? (
          <div aria-busy="true" aria-label="Loading models" className="flex flex-col gap-2">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : isError ? (
          <div
            role="alert"
            className="flex min-h-28 flex-col items-center justify-center gap-2 p-6 text-center"
          >
            <AlertCircle className="size-6 text-chatroom-status-error" aria-hidden="true" />
            <p className="text-sm font-medium text-chatroom-status-error">
              Couldn&apos;t load models
            </p>
            <p className="text-xs text-chatroom-text-muted">
              {error?.message ?? 'Failed to load models.'}
            </p>
            <Button variant="outline" size="sm" disabled={isFetching} onClick={onRetryModels}>
              {isFetching ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        ) : models.length === 0 ? (
          <div
            role="status"
            className="flex min-h-28 flex-col items-center justify-center gap-2 p-6 text-center"
          >
            <p className="text-sm text-chatroom-text-secondary">
              No opencode-go models are mirrored for chatroom-local-ai-gateway.
            </p>
            {warning ? <p className="text-xs text-chatroom-text-muted">{warning}</p> : null}
            <Button variant="outline" size="sm" disabled={isFetching} onClick={onRetryModels}>
              {isFetching ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-start gap-2 p-2 text-xs">
            <p className="text-chatroom-text-secondary">{`No models match "${filter}".`}</p>
            <Button type="button" variant="ghost" size="sm" onClick={() => onFilterChange('')}>
              Clear filter
            </Button>
          </div>
        ) : (
          <>
            {applyingFeedback ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 border border-chatroom-border bg-chatroom-bg-primary px-3 py-2 text-xs text-chatroom-text-muted"
              >
                <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {`Applying to ${formatModelCount(applyingFeedback.count)}…`}
                </span>
              </div>
            ) : null}
            {settledSuccess ? (
              <div
                role="status"
                aria-live="polite"
                className="flex items-start gap-2 border border-chatroom-status-success/40 bg-chatroom-status-success/10 px-3 py-2 text-xs text-chatroom-status-success"
              >
                <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {`Applied precedence from ${settledSuccess.sourceModel} to ${formatModelCount(settledSuccess.count)}.`}
                </span>
              </div>
            ) : null}
            {applyFeedback?.kind === 'error' ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 border border-chatroom-status-error/40 bg-chatroom-status-error/10 px-3 py-2 text-xs text-chatroom-status-error"
              >
                <span className="flex min-w-0 items-start gap-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                    {`Could not apply precedence from ${applyFeedback.sourceModel}. ${applyFeedback.message}`}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void runApply(applyFeedback.plan)}
                >
                  Retry
                </Button>
              </div>
            ) : null}
            {filter.trim() !== '' && models.length > 1 && filtered.length > 0 ? (
              <p className="text-xs text-chatroom-text-muted">
                {`Showing ${filtered.length} of ${models.length} ${models.length === 1 ? 'model' : 'models'}. Apply to all includes every model in the catalog.`}
              </p>
            ) : null}
            {filtered.map((model) => (
              <ModelPrecedenceCard
                key={model.baseModel}
                model={model}
                connections={connections}
                connectionsById={connectionsById}
                onSetPrecedence={onSetPrecedence}
                applyInProgress={applyInProgress}
                hasOtherModels={models.length > 1}
                otherModelsMatch={allOtherModelsMatch(models, model, connectionsById)}
                applyNotice={
                  applyNotice && settleReady && applyNotice.targetBaseModels.has(model.baseModel)
                    ? { nonce: applyNotice.nonce, sourceModel: applyNotice.sourceModel }
                    : undefined
                }
                onApplyToAll={(sourceModel, trigger) => openApplyDialog(sourceModel, trigger)}
                onHeadingRef={(element) => {
                  if (element) headingRefs.current.set(model.baseModel, element);
                  else headingRefs.current.delete(model.baseModel);
                }}
              />
            ))}
          </>
        )}
      </div>
      {dialogSourceBaseModel !== null && displayedDialogPlan ? (
        <ApplyPrecedenceDialog
          open={dialogSourceBaseModel !== null}
          plan={displayedDialogPlan}
          pending={applyInProgress}
          onCancel={cancelApplyDialog}
          onConfirm={handleConfirm}
        />
      ) : null}
    </section>
  );
}
