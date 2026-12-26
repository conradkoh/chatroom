import { createLogRepository, type LogRepository } from './log-repository.js';
import { openLogDatabase } from './open-log-database.js';
import type { LogEntry } from '../../../domain/entities/log-history.js';

export interface AgentLogSink {
  write(entry: LogEntry): void;
}
export type LogServer = AgentLogSink & {
  repository: LogRepository;
  flush(): void;
  close(): void;
};
export function createLogServer(
  dbPath: string,
  opts: { onWrite?: ((entry: LogEntry) => void) | undefined } = {}
): LogServer {
  const database = openLogDatabase(dbPath);
  const repository = createLogRepository(database);
  let pending: LogEntry[] = [];
  let retries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (!pending.length) return;
    const batch = pending;
    try {
      repository.appendBatch(batch);
      pending = [];
      retries = 0;
    } catch (e) {
      pending = batch;
      if (++retries >= 3) throw e;
    }
  };
  const schedule = () => {
    if (!timer)
      timer = setTimeout(() => {
        timer = undefined;
        flush();
      }, 100);
  };
  return {
    repository,
    write(e) {
      opts.onWrite?.(e);
      pending.push(e);
      if (pending.length >= 50) flush();
      else schedule();
    },
    flush,
    close() {
      if (timer) clearTimeout(timer);
      flush();
      database.close();
    },
  };
}
