import { AlertCircle } from 'lucide-react';

import type {
  ConnectionView,
  ModelRoutingView,
  PrecedenceSetAck,
  PrecedenceSetInput,
} from '../schemas';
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
};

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
}: Props) {
  const q = filter.trim().toLowerCase();
  const filtered = q ? models.filter((model) => model.model.toLowerCase().includes(q)) : models;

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
          filtered.map((model) => (
            <ModelPrecedenceCard
              key={model.baseModel}
              model={model}
              connections={connections}
              connectionsById={connectionsById}
              onSetPrecedence={onSetPrecedence}
            />
          ))
        )}
      </div>
    </section>
  );
}
