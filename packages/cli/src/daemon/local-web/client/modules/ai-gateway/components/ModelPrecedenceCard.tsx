import { Copy } from 'lucide-react';
import { useMemo } from 'react';

import { usePrecedenceOrder } from '../hooks/use-precedence-order';
import type { ApplyNotice } from '../hooks/use-precedence-order';
import type {
  ConnectionView,
  ModelRoutingView,
  PrecedenceSetAck,
  PrecedenceSetInput,
} from '../schemas';
import { PrecedenceAddConnectionPopover } from './PrecedenceAddConnectionPopover';
import { PrecedenceFeedbackStrip, PrecedenceListEditor } from './PrecedenceListEditor';

import { Button } from '@/components/ui/button';

type ApplyDisabledReason =
  | 'apply-in-progress'
  | 'source-saving'
  | 'source-save-error'
  | 'no-other-models'
  | 'all-models-match';

const DISABLED_REASON_COPY: Record<ApplyDisabledReason, string> = {
  'apply-in-progress': 'Apply in progress.',
  'source-saving': 'Unavailable while this model saves.',
  'source-save-error': 'Fix the save error on this model first.',
  'no-other-models': 'No other models to update.',
  'all-models-match': 'All other models already match.',
};

type Props = {
  model: ModelRoutingView;
  connections: ConnectionView[];
  connectionsById: Map<string, ConnectionView>;
  onSetPrecedence: (input: PrecedenceSetInput) => Promise<PrecedenceSetAck>;
  applyInProgress: boolean;
  hasOtherModels: boolean;
  otherModelsMatch: boolean;
  applyNotice?: ApplyNotice | undefined;
  onApplyToAll: (model: ModelRoutingView, trigger: HTMLButtonElement) => void;
  onHeadingRef?: ((element: HTMLHeadingElement | null) => void) | undefined;
};

export function ModelPrecedenceCard({
  model,
  connections,
  connectionsById,
  onSetPrecedence,
  applyInProgress,
  hasOtherModels,
  otherModelsMatch,
  applyNotice,
  onApplyToAll,
  onHeadingRef,
}: Props) {
  const effectiveIds = useMemo(
    () => model.connectionIds.filter((id) => connectionsById.has(id)),
    [model.connectionIds, connectionsById]
  );
  const available = useMemo(
    () => connections.filter((connection) => !effectiveIds.includes(connection.id)),
    [connections, effectiveIds]
  );
  const order = usePrecedenceOrder({
    model: model.baseModel,
    displayModel: model.model,
    connectionIds: effectiveIds,
    onSetPrecedence,
    applyInProgress,
    applyNotice,
  });

  const addToEmptyModel = (id: string) => {
    const label = connectionsById.get(id)?.label ?? '';
    void order.commit([id], { connectionId: id }, `Added ${label} to ${model.model}.`);
  };

  let disabledReason: ApplyDisabledReason | null = null;
  if (applyInProgress) disabledReason = 'apply-in-progress';
  else if (order.pending) disabledReason = 'source-saving';
  else if (order.feedback?.kind === 'error') disabledReason = 'source-save-error';
  else if (!hasOtherModels) disabledReason = 'no-other-models';
  else if (otherModelsMatch) disabledReason = 'all-models-match';

  return (
    <div className="flex flex-col gap-3 border border-chatroom-border bg-chatroom-bg-primary p-3 sm:p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h4
            ref={onHeadingRef}
            tabIndex={-1}
            className="line-clamp-2 break-all font-mono text-sm font-medium outline-none"
            title={model.model}
          >
            {model.model}
          </h4>
          {model.variants.length > 1 ? (
            <span className="text-xs text-chatroom-text-muted" title={model.variants.join(', ')}>
              {model.variants.length} variants
            </span>
          ) : null}
        </div>
        {effectiveIds.length > 0 ? (
          <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabledReason !== null}
              aria-label={`Apply precedence from ${model.model} to all other models`}
              aria-describedby={disabledReason ? `apply-helper-${model.baseModel}` : undefined}
              title={disabledReason ? DISABLED_REASON_COPY[disabledReason] : undefined}
              onClick={(event) => onApplyToAll(model, event.currentTarget)}
            >
              <Copy className="size-3.5" aria-hidden="true" />
              Apply to all
            </Button>
            {disabledReason ? (
              <span
                id={`apply-helper-${model.baseModel}`}
                className="max-w-full text-[10px] leading-snug text-chatroom-text-muted sm:max-w-[12rem] sm:text-right"
              >
                {DISABLED_REASON_COPY[disabledReason]}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      {effectiveIds.length === 0 ? (
        <>
          <div className="flex flex-col items-start gap-2 border border-dashed border-chatroom-border p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-chatroom-text-secondary">
              Unconfigured
            </p>
            <p className="text-xs text-chatroom-text-muted">
              Requests for this model fail until you add a connection in AI Gateway.
            </p>
            {available.length > 0 ? (
              <PrecedenceAddConnectionPopover
                model={model.model}
                available={available}
                disabled={order.pending || applyInProgress}
                onAdd={(id) => addToEmptyModel(id)}
              />
            ) : null}
          </div>
          <PrecedenceFeedbackStrip
            feedback={order.feedback}
            disabled={applyInProgress}
            onRetry={() => void order.retry()}
          />
          <p className="sr-only" role="status" aria-live="polite">
            {order.announcement}
          </p>
        </>
      ) : (
        <>
          <PrecedenceListEditor
            model={model.model}
            connectionsById={connectionsById}
            availableConnections={available}
            order={order}
            disabled={applyInProgress}
          />
          {available.length === 0 ? (
            <p className="text-xs text-chatroom-text-muted">All connections added</p>
          ) : null}
        </>
      )}
    </div>
  );
}
