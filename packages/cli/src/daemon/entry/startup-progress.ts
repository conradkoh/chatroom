/**
 * Daemon Startup Progress — timestamped log entries for daemon startup phases.
 *
 * Writes each phase to stdout (pm2) and to the local log store through the
 * supplied sink. Entries carry a dedicated daemon startup source and
 * `machineId` metadata, with no `chatroomId` metadata, so they appear in the
 * daemon-scoped `chatroom logs` view and not in chatroom-scoped output.
 */

import type { AgentLogSink, LogEntry } from '../../infrastructure/log-server/index.js';

/** Source value of every daemon startup progress entry. */
const DAEMON_STARTUP_LOG_SOURCE = 'daemon.startup';

/** One startup phase that can delay command readiness. */
export type DaemonStartupPhase =
  | 'lock-cleanup'
  | 'auth-machine'
  | 'ai-gateway'
  | 'local-web'
  | 'subscribers'
  | 'task-inbox'
  | 'workspace-service'
  | 'agent-config-start'
  | 'agent-config-end'
  | 'command-ready';

export interface DaemonStartupRecordOptions {
  level?: LogEntry['level'] | undefined;
  error?: unknown;
  durationMs?: number | undefined;
}

export interface DaemonStartupProgress {
  /** Attach the machine identity, flushing entries recorded before it is known. */
  bindMachineId(machineId: string): void;
  /** Record one completed or failed startup phase. */
  record(phase: DaemonStartupPhase, message: string, options?: DaemonStartupRecordOptions): void;
  /** Record the final command readiness entry with elapsed time since daemon start. */
  recordCommandReady(): void;
}

export interface CreateDaemonStartupProgressOptions {
  /** Wall-clock time captured when the daemon process began starting. */
  startedAt: number;
  logSink?: AgentLogSink | undefined;
  now?: () => number;
  print?: (line: string) => void;
}

interface PendingEntry {
  timestamp: number;
  level: LogEntry['level'];
  phase: DaemonStartupPhase;
  message: string;
  elapsedMs: number;
  durationMs?: number | undefined;
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatStdoutTimestamp(timestamp: number): string {
  return new Date(timestamp).toISOString().replace('T', ' ').substring(0, 19);
}

function nextMonotonicTimestamp(at: number, lastTimestamp: number): number {
  return at > lastTimestamp ? at : lastTimestamp + 1;
}

function resolveLevel(options: DaemonStartupRecordOptions): LogEntry['level'] {
  if (options.level !== undefined) return options.level;
  return options.error === undefined ? 'info' : 'warn';
}

function formatRecordMessage(message: string, error: unknown): string {
  if (error === undefined) return message;
  return `${message}: ${errorReason(error)}`;
}

function buildMetadata(machineId: string, entry: PendingEntry): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    machineId,
    phase: entry.phase,
    elapsedMs: entry.elapsedMs,
  };
  if (entry.durationMs !== undefined) metadata.durationMs = entry.durationMs;
  return metadata;
}

export function createDaemonStartupProgress(
  options: CreateDaemonStartupProgressOptions
): DaemonStartupProgress {
  const now = options.now ?? Date.now;
  const print = options.print ?? ((line: string) => console.log(line));
  let machineId: string | undefined;
  let lastTimestamp = 0;
  const pending: PendingEntry[] = [];
  const recordedPhases = new Set<DaemonStartupPhase>();

  const emit = (pendingEntry: PendingEntry, boundMachineId: string): void => {
    const entry: LogEntry = {
      timestamp: pendingEntry.timestamp,
      level: pendingEntry.level,
      source: DAEMON_STARTUP_LOG_SOURCE,
      message: pendingEntry.message,
      metadata: buildMetadata(boundMachineId, pendingEntry),
    };
    print(`[${formatStdoutTimestamp(pendingEntry.timestamp)}] ${pendingEntry.message}`);
    options.logSink?.write(entry);
  };

  const recordAt = (
    phase: DaemonStartupPhase,
    message: string,
    at: number,
    recordOptions: DaemonStartupRecordOptions = {}
  ): void => {
    // One entry per startup phase: a fatal path can record the same failing
    // phase again while it unwinds, and that must not duplicate the entry.
    if (recordedPhases.has(phase)) return;
    recordedPhases.add(phase);

    // Timestamps must increase even when consecutive phases finish in the same ms.
    const timestamp = nextMonotonicTimestamp(at, lastTimestamp);
    lastTimestamp = timestamp;
    const pendingEntry: PendingEntry = {
      timestamp,
      level: resolveLevel(recordOptions),
      phase,
      message: formatRecordMessage(message, recordOptions.error),
      elapsedMs: Math.max(0, at - options.startedAt),
      durationMs: recordOptions.durationMs,
    };
    if (machineId === undefined) {
      pending.push(pendingEntry);
      return;
    }
    emit(pendingEntry, machineId);
  };

  const record = (
    phase: DaemonStartupPhase,
    message: string,
    recordOptions?: DaemonStartupRecordOptions
  ): void => {
    recordAt(phase, message, now(), recordOptions);
  };

  return {
    bindMachineId(nextMachineId: string): void {
      if (!nextMachineId) return;
      if (machineId === undefined) {
        machineId = nextMachineId;
        for (const entry of pending.splice(0)) emit(entry, machineId);
        return;
      }
      machineId = nextMachineId;
    },
    record,
    recordCommandReady(): void {
      const at = now();
      const elapsedMs = Math.max(0, at - options.startedAt);
      recordAt(
        'command-ready',
        `command processing ready — command readiness reached ${elapsedMs} ms after daemon start`,
        at
      );
    },
  };
}
