/** Pure log record shapes and reader port shared by the log use cases. */

export type LogEntryLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogEntry = {
  timestamp: number;
  level: LogEntryLevel;
  source: string;
  stream?: 'stdout' | 'stderr' | undefined;
  message: string;
  metadata?: Record<string, unknown> | undefined;
};

export type StoredLogEntry = LogEntry & { id: number };

export type LogDimensions = { roles: string[]; harnesses: string[] };

export type LogHistoryReader = {
  queryAfterId(
    afterId?: number,
    limit?: number,
    source?: string,
    chatroomId?: string,
    role?: string,
    harness?: string,
    fromTimestamp?: number,
    toTimestamp?: number
  ): StoredLogEntry[];
  queryHistory(
    beforeId?: number,
    limit?: number,
    source?: string,
    chatroomId?: string,
    role?: string,
    harness?: string,
    fromTimestamp?: number,
    toTimestamp?: number
  ): StoredLogEntry[];
  listSources(limit?: number): string[];
};
