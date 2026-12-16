import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ClaimedDelete, DeleteRequestClient } from './delete-request-client.js';
import { createHostRequestPoller } from './host-request-poller.js';
import type {
  ClaimedStartRequest,
  EphemeralStartRequestId,
  StartRequestClient,
} from './start-request-client.js';

const REQUEST_ID = 'request-1' as unknown as EphemeralStartRequestId;
const CLAIM: ClaimedStartRequest = { requestId: REQUEST_ID, attemptCount: 1, runDeadline: 100 };

class FakeClient implements StartRequestClient {
  readonly claims: ClaimedStartRequest[] = [];
  readonly claimInputs: {
    hostId: string;
    hostName: string;
    servedMachineId?: string | null;
  }[] = [];
  renewals = 0;
  renewalFailure: Error | null = null;
  claimFailure: Error | null = null;

  async claimNext(input: {
    hostId: string;
    hostName: string;
    servedMachineId?: string | null;
  }): Promise<ClaimedStartRequest | null> {
    this.claimInputs.push(input);
    if (this.claimFailure !== null) throw this.claimFailure;
    return this.claims.shift() ?? null;
  }

  async renew(): Promise<void> {
    this.renewals += 1;
    if (this.renewalFailure !== null) throw this.renewalFailure;
  }

  async reportStep(): Promise<void> {}

  async complete(): Promise<void> {}

  async markWorkspaceCopied(): Promise<boolean> {
    return true;
  }

  async reportCredentialWarning(): Promise<void> {}
}

class FakeDeleteClient implements DeleteRequestClient {
  claimResult: ClaimedDelete | null = null;
  readonly acknowledged: string[] = [];
  readonly failures: { chatroomId: string; reason: string }[] = [];
  claimFailure: Error | null = null;

  async claimNext(): Promise<ClaimedDelete | null> {
    if (this.claimFailure !== null) throw this.claimFailure;
    return this.claimResult;
  }

  async acknowledge(input: { chatroomId: string }): Promise<void> {
    this.acknowledged.push(input.chatroomId);
  }

  async fail(input: { chatroomId: string; reason: string }): Promise<void> {
    this.failures.push(input);
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function pollerWith(
  client: FakeClient,
  execute: (request: ClaimedStartRequest) => Promise<void>,
  warnings: string[],
  sleep: (ms: number) => Promise<void> = async () => undefined,
  deletes?: {
    client: DeleteRequestClient;
    execute: (claimed: ClaimedDelete) => Promise<void>;
  },
  servedMachineId?: string | null
) {
  return createHostRequestPoller({
    client,
    hostId: 'host-1',
    hostName: 'host-one',
    ...(servedMachineId === undefined ? {} : { servedMachineId }),
    ...(deletes === undefined ? {} : { deletes }),
    execute,
    pollIntervalMs: 5_000,
    leaseRenewMs: 30_000,
    now: () => 0,
    sleep,
    warn: (message) => warnings.push(message),
  });
}

describe('createHostRequestPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('claims one request per tick and executes it', async () => {
    const client = new FakeClient();
    client.claims.push(CLAIM);
    const executed: ClaimedStartRequest[] = [];
    const poller = pollerWith(
      client,
      async (request) => {
        executed.push(request);
      },
      []
    );

    await poller.tickNow();
    await poller.tickNow();

    expect(executed).toEqual([CLAIM]);
    expect(client.claims).toEqual([]);
  });

  it('renews the lease on the interval while the create runs', async () => {
    const client = new FakeClient();
    client.claims.push(CLAIM);
    const gate = deferred();
    const poller = pollerWith(client, async () => await gate.promise, []);

    const tick = poller.tickNow();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.renewals).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.renewals).toBe(2);

    gate.resolve();
    await tick;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(client.renewals).toBe(2);
  });

  it('warns once and stops renewing after three consecutive failures', async () => {
    const client = new FakeClient();
    client.claims.push(CLAIM);
    client.renewalFailure = new Error('backend offline');
    const warnings: string[] = [];
    const gate = deferred();
    const poller = pollerWith(client, async () => await gate.promise, warnings);

    const tick = poller.tickNow();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(90_000);

    expect(client.renewals).toBe(3);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Stopped renewing start request');

    gate.resolve();
    await tick;
  });

  it('warns and keeps running when a claim fails', async () => {
    const client = new FakeClient();
    client.claimFailure = new Error('no stored session');
    const warnings: string[] = [];
    const poller = pollerWith(client, async () => undefined, warnings);

    await expect(poller.tickNow()).resolves.toBeUndefined();
    expect(warnings[0]).toContain('Could not poll for a start request');
  });

  it('serves a claimed delete before a start request', async () => {
    const client = new FakeClient();
    client.claims.push(CLAIM);
    const deletes = new FakeDeleteClient();
    deletes.claimResult = {
      chatroomId: 'chatroom-1' as ClaimedDelete['chatroomId'],
      attemptCount: 1,
    };
    const executed: string[] = [];
    const poller = pollerWith(
      client,
      async () => undefined,
      [],
      async () => undefined,
      {
        client: deletes,
        execute: async (claimed) => {
          executed.push(claimed.chatroomId);
        },
      }
    );

    await poller.tickNow();

    expect(executed).toEqual(['chatroom-1']);
    expect(client.claimInputs).toEqual([]);
    expect(client.claims).toHaveLength(1);
  });

  it('claims a start when no delete is pending and passes the served machine', async () => {
    const client = new FakeClient();
    client.claims.push(CLAIM);
    const deletes = new FakeDeleteClient();
    const poller = pollerWith(
      client,
      async () => undefined,
      [],
      async () => undefined,
      { client: deletes, execute: async () => undefined },
      'machine-abc'
    );

    await poller.tickNow();

    expect(deletes.claimResult).toBeNull();
    expect(client.claimInputs).toEqual([
      { hostId: 'host-1', hostName: 'host-one', servedMachineId: 'machine-abc' },
    ]);
  });

  it('warns and keeps running when a delete claim fails', async () => {
    const client = new FakeClient();
    const deletes = new FakeDeleteClient();
    deletes.claimFailure = new Error('backend offline');
    const warnings: string[] = [];
    const poller = pollerWith(
      client,
      async () => undefined,
      warnings,
      async () => undefined,
      {
        client: deletes,
        execute: async () => undefined,
      }
    );

    await poller.tickNow();

    expect(warnings[0]).toContain('Could not poll for a delete request');
    expect(client.claimInputs).toEqual([]);
  });

  it('stops cleanly while the idle loop waits', async () => {
    const client = new FakeClient();
    const sleepCalled = deferred();
    const poller = pollerWith(
      client,
      async () => undefined,
      [],
      () => {
        sleepCalled.resolve();
        return new Promise<void>(() => undefined);
      }
    );

    poller.start();
    await sleepCalled.promise;
    await expect(poller.stop()).resolves.toBeUndefined();
  });

  it('finishes an in-flight execute before stop resolves', async () => {
    const client = new FakeClient();
    client.claims.push(CLAIM);
    const gate = deferred();
    let finished = false;
    const poller = pollerWith(client, async () => {
      await gate.promise;
      finished = true;
    }, []);

    const tick = poller.tickNow();
    await vi.advanceTimersByTimeAsync(0);
    const stopping = poller.stop();
    expect(finished).toBe(false);
    gate.resolve();
    await stopping;
    expect(finished).toBe(true);
    await tick;
  });
});
