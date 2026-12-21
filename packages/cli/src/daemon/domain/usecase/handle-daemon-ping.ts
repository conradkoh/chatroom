/**
 * `daemon.ping` command — respond to the probe and record the `daemon.pong` audit event.
 */

/** One `daemon.pong` audit event written to the daemon-local log. */
export type DaemonPongAuditEvent = {
  timestamp: number;
  type: 'daemon.pong';
  machineId: string;
  pingEventId: string;
};

export interface HandleDaemonPingDeps {
  machineId: string;
  /** Persists one audit event to the daemon-local log. */
  logEvent: (event: DaemonPongAuditEvent) => Promise<void>;
  /** Prints the pong response. Defaults to the daemon ping line. */
  respond?: (() => void) | undefined;
}

export interface DaemonPingEvent {
  _id: string;
}

export async function handleDaemonPing(
  deps: HandleDaemonPingDeps,
  event: DaemonPingEvent
): Promise<void> {
  (deps.respond ?? defaultRespond)();
  await deps.logEvent({
    timestamp: Date.now(),
    type: 'daemon.pong',
    machineId: deps.machineId,
    pingEventId: event._id,
  });
}

function defaultRespond(): void {
  console.log(`   ↪ Responding: pong`);
}
