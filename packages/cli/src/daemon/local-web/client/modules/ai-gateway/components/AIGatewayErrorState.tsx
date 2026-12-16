import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';

type Props = {
  title: string;
  message: string;
  isRetrying: boolean;
  onRetry: () => void;
};

export function AIGatewayErrorState({ title, message, isRetrying, onRetry }: Props) {
  return (
    <div
      role="alert"
      className="mx-auto flex min-h-[280px] w-full max-w-lg flex-col items-center justify-center gap-3 border border-chatroom-status-error/30 bg-chatroom-bg-secondary p-6 text-center sm:p-8"
    >
      <AlertCircle className="size-8 text-chatroom-status-error" aria-hidden="true" />
      <h3 className="text-sm font-medium text-chatroom-status-error sm:text-base">{title}</h3>
      <p className="text-xs text-chatroom-text-muted">{message}</p>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={isRetrying}>
        {isRetrying ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="size-4" aria-hidden="true" />
        )}
        {isRetrying ? 'Retrying…' : 'Retry'}
      </Button>
    </div>
  );
}
