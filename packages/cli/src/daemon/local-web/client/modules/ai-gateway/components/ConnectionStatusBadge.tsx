import { AlertCircle, CircleCheck, Clock } from 'lucide-react';

import { formatCooldownLabel, formatFailureKind, formatGatewayDateTime } from '../format';
import type { ConnectionStatusView } from '../schemas';

import { Badge } from '@/components/ui/badge';

export function ConnectionStatusBadge({ status }: { status: ConnectionStatusView | undefined }) {
  const health = status?.health ?? 'ready';
  if (health === 'cooling_down') {
    const detail = [
      status?.lastFailureKind ? formatFailureKind(status.lastFailureKind) : null,
      status?.lastFailureReason,
      formatGatewayDateTime(status?.lastFailureAt),
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <Badge
          variant="outline"
          className="border-chatroom-status-warning/40 text-chatroom-status-warning"
        >
          <Clock className="size-3" aria-hidden="true" />
          {formatCooldownLabel(status?.cooldownUntil)}
        </Badge>
        {detail ? (
          <p className="truncate text-xs text-chatroom-text-muted" title={detail}>
            {detail}
          </p>
        ) : null}
      </div>
    );
  }
  if (health === 'error') {
    const detail = [
      status?.lastFailureKind ? formatFailureKind(status.lastFailureKind) : null,
      status?.lastFailureReason,
      formatGatewayDateTime(status?.lastFailureAt),
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <Badge
          variant="outline"
          className="border-chatroom-status-error/40 text-chatroom-status-error"
        >
          <AlertCircle className="size-3" aria-hidden="true" />
          Error
        </Badge>
        {detail ? (
          <p className="truncate text-xs text-chatroom-text-muted" title={detail}>
            {detail}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <Badge
      variant="outline"
      className="border-chatroom-status-success/40 text-chatroom-status-success"
    >
      <CircleCheck className="size-3" aria-hidden="true" />
      Ready
    </Badge>
  );
}
