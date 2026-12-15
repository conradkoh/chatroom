import { AlertCircle, CircleCheck, CircleX, Clock } from 'lucide-react';

import { formatGatewayDateTime, formatGatewayTime, formatKeyCheckStatus } from '../format';
import type { KeyCheckEntryView } from '../schemas';

import { Badge } from '@/components/ui/badge';

const STATUS_STYLE = {
  valid: {
    className: 'border-chatroom-status-success/40 text-chatroom-status-success',
    Icon: CircleCheck,
  },
  invalid: {
    className: 'border-chatroom-status-error/40 text-chatroom-status-error',
    Icon: CircleX,
  },
  rate_limited: {
    className: 'border-chatroom-status-warning/40 text-chatroom-status-warning',
    Icon: Clock,
  },
  could_not_verify: {
    className: 'border-chatroom-border-strong text-chatroom-text-secondary',
    Icon: AlertCircle,
  },
} as const;

export function ConnectionKeyCheckResult({ check }: { check: KeyCheckEntryView }) {
  if (check.status === 'checking') return null;
  const style = STATUS_STYLE[check.status];
  const checkedTime = formatGatewayTime(check.checkedAt);
  const showHttp =
    check.httpStatus !== undefined &&
    !(check.reason?.includes(`HTTP ${check.httpStatus}`) ?? false);
  const reasonText =
    check.status === 'rate_limited'
      ? `Key accepted, but unavailable now.${check.reason ? ` ${check.reason}` : ''}`
      : check.reason;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col gap-1 border border-chatroom-border bg-chatroom-bg-secondary px-2 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant="outline" className={style.className}>
          <style.Icon className="size-3" aria-hidden="true" />
          {formatKeyCheckStatus(check.status)}
        </Badge>
        {checkedTime ? (
          <span
            className="font-mono text-[11px] tabular-nums text-chatroom-text-muted"
            title={formatGatewayDateTime(check.checkedAt)}
          >
            Checked {checkedTime}
          </span>
        ) : null}
        {showHttp ? (
          <span className="font-mono text-[11px] tabular-nums text-chatroom-text-muted">
            HTTP {check.httpStatus}
          </span>
        ) : null}
      </div>
      {reasonText ? (
        <p
          className="line-clamp-2 break-words text-[11px] text-chatroom-text-muted"
          title={reasonText}
        >
          {reasonText}
        </p>
      ) : null}
    </div>
  );
}
