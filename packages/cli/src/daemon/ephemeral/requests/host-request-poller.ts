/**
 * Host pull loop for backend start requests.
 *
 * The workspace host daemon polls the backend over its own stored session. It
 * claims at most one request at a time, renews the lease while the setup runs,
 * and finishes the in-flight setup before a shutdown. It never listens for an
 * inbound backend call. A delete is served before a start.
 */

import type { ClaimedDelete, DeleteRequestClient } from './delete-request-client.js';
import type { ClaimedStartRequest, StartRequestClient } from './start-request-client.js';

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_LEASE_RENEW_MS = 30_000;
/** Consecutive renew failures after which the poller stops trying. */
const MAX_RENEW_FAILURES = 3;

export interface HostRequestPoller {
  start(): void;
  stop(): Promise<void>;
  /** Run one claim-and-execute cycle. Used by tests and the proof. */
  tickNow(): Promise<void>;
}

export interface HostRequestPollerArgs {
  client: StartRequestClient;
  hostId: string;
  hostName: string;
  /** The registered machine this workspace host runs beside. `null` clears presence. */
  servedMachineId?: string | null;
  execute: (request: ClaimedStartRequest) => Promise<void>;
  /** Host-pulled chatroom deletes. A delete is served before a start. */
  deletes?: {
    client: DeleteRequestClient;
    execute: (claimed: ClaimedDelete) => Promise<void>;
  };
  pollIntervalMs?: number;
  leaseRenewMs?: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  warn: (message: string) => void;
}

/** Create the workspace host daemon's start-request poller. */
export function createHostRequestPoller(args: HostRequestPollerArgs): HostRequestPoller {
  const pollIntervalMs = args.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const leaseRenewMs = args.leaseRenewMs ?? DEFAULT_LEASE_RENEW_MS;

  let stopped = false;
  let looping = false;
  let inFlight: Promise<void> | null = null;
  let wake: (() => void) | null = null;

  /** Resolve after `ms`, or when `stop` asks the loop to wake. */
  function waitForNextPoll(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        if (wake === finish) wake = null;
        resolve();
      };
      wake = finish;
      void args.sleep(ms).then(finish);
    });
  }

  /** Renew the lease until the create finishes. */
  async function runWithRenewal(claimed: ClaimedStartRequest): Promise<void> {
    let failures = 0;
    const timer = setInterval(() => {
      void args.client
        .renew(claimed.requestId)
        .then(() => {
          failures = 0;
        })
        .catch((error: unknown) => {
          failures += 1;
          if (failures < MAX_RENEW_FAILURES) return;
          clearInterval(timer);
          args.warn(
            `Stopped renewing start request ${claimed.requestId} after ${MAX_RENEW_FAILURES} failures at ${args.now()}: ${(error as Error).message}`
          );
        });
    }, leaseRenewMs);

    try {
      await args.execute(claimed);
    } catch (error) {
      args.warn(`Start request ${claimed.requestId} did not finish: ${(error as Error).message}`);
    } finally {
      clearInterval(timer);
    }
  }

  /** Serve one delete before one start, so a user waiting on a delete is not queued behind a create. */
  // fallow-ignore-next-line complexity
  async function claimDelete(): Promise<boolean> {
    if (args.deletes === undefined) return false;
    let claimed: ClaimedDelete | null;
    try {
      claimed = await args.deletes.client.claimNext({ hostId: args.hostId });
    } catch (error) {
      args.warn(`Could not poll for a delete request: ${(error as Error).message}`);
      return true;
    }
    if (claimed === null) return false;
    try {
      await args.deletes.execute(claimed);
    } catch (error) {
      args.warn(`Delete request ${claimed.chatroomId} did not finish: ${(error as Error).message}`);
    }
    return true;
  }

  // fallow-ignore-next-line complexity
  async function claimAndRun(): Promise<void> {
    if (await claimDelete()) return;

    let claimed: ClaimedStartRequest | null;
    try {
      claimed = await args.client.claimNext({
        hostId: args.hostId,
        hostName: args.hostName,
        ...(args.servedMachineId === undefined ? {} : { servedMachineId: args.servedMachineId }),
      });
    } catch (error) {
      args.warn(`Could not poll for a start request: ${(error as Error).message}`);
      return;
    }
    if (claimed === null) return;
    await runWithRenewal(claimed);
  }

  async function tickNow(): Promise<void> {
    if (inFlight !== null) return await inFlight;
    inFlight = claimAndRun().finally(() => {
      inFlight = null;
    });
    return await inFlight;
  }

  async function loop(): Promise<void> {
    if (looping) return;
    looping = true;
    try {
      while (!stopped) {
        await tickNow();
        if (stopped) break;
        await waitForNextPoll(pollIntervalMs);
      }
    } finally {
      looping = false;
    }
  }

  return {
    start() {
      stopped = false;
      void loop();
    },
    async stop() {
      stopped = true;
      wake?.();
      if (inFlight !== null) await inFlight.catch(() => undefined);
    },
    tickNow,
  };
}
