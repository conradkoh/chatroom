import { CircleCheck } from 'lucide-react';

import { Badge } from '@/components/ui/badge';

export function GatewayStatusBanner({ port }: { port: number }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border border-chatroom-border bg-chatroom-bg-secondary px-3 py-2 text-xs">
      <Badge
        variant="outline"
        className="border-chatroom-status-success/40 text-chatroom-status-success"
      >
        <CircleCheck className="size-3" aria-hidden="true" />
        Gateway ready
      </Badge>
      <span className="font-mono tabular-nums text-chatroom-text-muted">127.0.0.1:{port}</span>
    </div>
  );
}
