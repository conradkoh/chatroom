import { AlertCircle } from 'lucide-react';

import { ChatroomSelect } from './ChatroomSelect';
import { DimensionSelect } from './DimensionSelect';
import { TimeRangeFilter } from './TimeRangeFilter';

import type { ChatroomListItem } from '@/api/types';
import type { LogDimensionsStatus } from '@/hooks/use-daemon-logs';
import type { LogTimePreset } from '@/lib/log-time-range';

export type LogFilterValues = {
  chatroomId?: string | undefined;
  role?: string | undefined;
  harness?: string | undefined;
  timeRange?: LogTimePreset | undefined;
  fromMs?: number | undefined;
  toMs?: number | undefined;
};
type Props = {
  chatrooms: ChatroomListItem[];
  chatroomsLoading?: boolean | undefined;
  chatroomsError?: boolean | undefined;
  roles: string[];
  harnesses: string[];
  dimensionsStatus?: LogDimensionsStatus | undefined;
  values: LogFilterValues;
  onChange: (v: LogFilterValues) => void;
  disabled?: boolean | undefined;
};
export function LogFiltersBar({
  chatrooms,
  chatroomsLoading,
  chatroomsError,
  roles,
  harnesses,
  dimensionsStatus,
  values,
  onChange,
  disabled,
}: Props) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <TimeRangeFilter
        value={{ timeRange: values.timeRange, fromMs: values.fromMs, toMs: values.toMs }}
        onChange={(time) => onChange({ ...values, ...time })}
        disabled={disabled}
      />
      <ChatroomSelect
        chatrooms={chatrooms}
        value={values.chatroomId}
        onChange={(chatroomId) => onChange({ ...values, chatroomId })}
        disabled={disabled}
        isLoading={chatroomsLoading}
        isError={chatroomsError}
      />
      <DimensionSelect
        label="Role"
        options={roles}
        value={values.role}
        onChange={(role) => onChange({ ...values, role })}
        disabled={disabled}
        allLabel="All roles"
        choicesStatus={dimensionsStatus}
      />
      <DimensionSelect
        label="Harness"
        options={harnesses}
        value={values.harness}
        onChange={(harness) => onChange({ ...values, harness })}
        disabled={disabled}
        allLabel="All harnesses"
        choicesStatus={dimensionsStatus}
      />
      {dimensionsStatus === 'failed' && (
        <div
          role="status"
          title="Change the chatroom or time range to load the choices again"
          className="inline-flex items-center gap-1 text-xs text-chatroom-text-muted"
        >
          <AlertCircle
            className="size-3 shrink-0 text-chatroom-status-warning"
            aria-hidden="true"
          />
          <span>Filter choices did not refresh</span>
        </div>
      )}
    </div>
  );
}
