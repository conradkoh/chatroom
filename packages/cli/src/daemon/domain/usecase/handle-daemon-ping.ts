/**
 * `daemon.ping` command — respond to the probe and record the `daemon.pong` audit event.
 */

export interface HandleDaemonPingDeps {
  machineId: string;
  /** Persists one audit event to the daemon-local log. */
  logEvent: (event: Record<string, unknown>) => Promise<void>;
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
