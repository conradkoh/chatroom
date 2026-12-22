import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { describe, expect, it, vi } from 'vitest';

import { startGitRequestSubscriber } from './git-request.js';
import { api } from '../../../api.js';
import { createWorkspaceMembershipFeed } from '../state-feed/workspace-membership-feed.js';

const SESSION_ID = 'session-git-request';
const MACHINE_ID = 'machine-git-request';
const MEMBERSHIP = getFunctionName(api.workspaces.listRegisteredWorkingDirsForMachine);
const PENDING = getFunctionName(api.workspaces.getPendingRequestsForWorkspace);
const OBSERVATION_LIST = getFunctionName(api.workspaces.listWorkspacesForMachine);

type Subscription = {
  name: string;
  args: Record<string, unknown>;
  callback: (result: unknown) => void;
  active: boolean;
  unsubscribe: ReturnType<typeof vi.fn>;
};

/** Fake Convex client. Each `onUpdate` is recorded by query name, and unsubscribing marks it inactive. */
function fakeClient() {
  const subscriptions: Subscription[] = [];
  const wsClient = {
    onUpdate: vi.fn(
      (query: unknown, args: Record<string, unknown>, callback: (result: unknown) => void) => {
        const sub: Subscription = {
          name: getFunctionName(query as Parameters<typeof getFunctionName>[0]),
          args,
          callback,
          active: true,
          unsubscribe: vi.fn(() => {
            sub.active = false;
          }),
        };
        subscriptions.push(sub);
        return sub.unsubscribe as unknown as () => void;
      }
    ),
    query: vi.fn().mockResolvedValue([]),
    mutation: vi.fn().mockResolvedValue(null),
  } as unknown as ConvexClient;

  const active = (name: string) => subscriptions.filter((sub) => sub.name === name && sub.active);
  return {
    wsClient,
    subscriptions,
    /** Delivers a registered-directory snapshot to the membership subscription. */
    snapshot(workingDirs: unknown) {
      for (const sub of active(MEMBERSHIP)) sub.callback(workingDirs);
    },
    /** Delivers pending requests to the active watch for `workingDir`. */
    pending(workingDir: string, requests: unknown[]) {
      for (const sub of active(PENDING)) {
        if (sub.args.workingDir === workingDir) sub.callback(requests);
      }
    },
    /** Every watch ever created for `workingDir`. */
    watchesFor(workingDir: string) {
      return subscriptions.filter(
        (sub) => sub.name === PENDING && sub.args.workingDir === workingDir
      );
    },
    activeWatchCount() {
      return active(PENDING).length;
    },
  };
}

function startWith(client: ReturnType<typeof fakeClient>) {
  const onDrain = vi.fn(async () => {});
  const membershipFeed = createWorkspaceMembershipFeed({
    wsClient: client.wsClient,
    sessionId: SESSION_ID,
    machineId: MACHINE_ID,
  });
  const handle = startGitRequestSubscriber(
    { wsClient: client.wsClient, sessionId: SESSION_ID, machineId: MACHINE_ID },
    membershipFeed,
    onDrain
  );
  return { handle, onDrain };
}

describe('git-request subscriber follows registered workspaces', () => {
  it('a membership snapshot creates one watcher per registered directory', async () => {
    const client = fakeClient();
    const { handle, onDrain } = startWith(client);

    client.snapshot(['/a', '/b']);
    client.pending('/a', [{ _id: 'req-a' }]);
    client.pending('/b', [{ _id: 'req-b' }]);

    expect(client.watchesFor('/a')).toHaveLength(1);
    expect(client.watchesFor('/b')).toHaveLength(1);
    expect(client.watchesFor('/a')[0].args).toEqual({
      sessionId: SESSION_ID,
      machineId: MACHINE_ID,
      workingDir: '/a',
    });
    expect(client.activeWatchCount()).toBe(2);
    expect(onDrain).toHaveBeenCalledTimes(3);
    await handle.stop();
  });

  it('duplicate registered directories share one watch', async () => {
    const client = fakeClient();
    const { handle } = startWith(client);

    client.snapshot(['/a', '/a']);

    expect(client.watchesFor('/a')).toHaveLength(1);
    expect(client.activeWatchCount()).toBe(1);
    await handle.stop();
  });

  it('removing a directory unsubscribes its watcher', async () => {
    const client = fakeClient();
    const { handle } = startWith(client);
    client.snapshot(['/a', '/b']);

    client.snapshot(['/b']);

    expect(client.watchesFor('/a')[0].unsubscribe).toHaveBeenCalledTimes(1);
    expect(client.watchesFor('/b')[0].unsubscribe).not.toHaveBeenCalled();
    expect(client.activeWatchCount()).toBe(1);
    await handle.stop();
  });

  it('an added directory gets a watcher without restarting the subscriber', async () => {
    const client = fakeClient();
    const { handle } = startWith(client);
    client.snapshot(['/a']);
    const membershipSubscriptions = client.subscriptions.filter((sub) => sub.name === MEMBERSHIP);

    client.snapshot(['/a', '/c']);

    expect(client.watchesFor('/c')).toHaveLength(1);
    expect(client.watchesFor('/a')).toHaveLength(1);
    expect(client.subscriptions.filter((sub) => sub.name === MEMBERSHIP)).toEqual(
      membershipSubscriptions
    );
    await handle.stop();
  });

  it('a malformed membership payload keeps the existing watches', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = fakeClient();
    const { handle } = startWith(client);
    client.snapshot(['/a']);

    client.snapshot({ workingDir: '/a' });

    expect(warn).toHaveBeenCalled();
    expect(client.watchesFor('/a')).toHaveLength(1);
    expect(client.watchesFor('/a')[0].unsubscribe).not.toHaveBeenCalled();
    warn.mockRestore();
    await handle.stop();
  });

  it('a repeated request id drains once', async () => {
    const client = fakeClient();
    const { handle, onDrain } = startWith(client);
    client.snapshot(['/a']);
    onDrain.mockClear();

    client.pending('/a', [{ _id: 'req-1' }]);
    client.pending('/a', [{ _id: 'req-1' }]);

    expect(onDrain).toHaveBeenCalledTimes(1);
    await handle.stop();
  });

  it('a request id shared across workspaces drains once', async () => {
    const client = fakeClient();
    const { handle, onDrain } = startWith(client);
    client.snapshot(['/a', '/b']);
    onDrain.mockClear();

    client.pending('/a', [{ _id: 'req-1' }]);
    client.pending('/b', [{ _id: 'req-1' }]);

    expect(onDrain).toHaveBeenCalledTimes(1);
    await handle.stop();
  });

  it('stop unsubscribes the membership subscription and every watcher', async () => {
    const client = fakeClient();
    const { handle, onDrain } = startWith(client);
    client.snapshot(['/a', '/b']);

    await handle.stop();
    onDrain.mockClear();
    client.pending('/a', [{ _id: 'req-1' }]);
    client.snapshot(['/c']);

    expect(client.subscriptions.filter((sub) => sub.active)).toEqual([]);
    expect(
      client.subscriptions.filter((sub) => sub.name === MEMBERSHIP)[0].unsubscribe
    ).toHaveBeenCalledTimes(1);
    expect(onDrain).not.toHaveBeenCalled();
  });

  it('no call reads the observation-filtered workspace list', async () => {
    const client = fakeClient();
    const { handle } = startWith(client);
    client.snapshot(['/a']);
    await handle.stop();

    expect(client.wsClient.query).not.toHaveBeenCalled();
    expect(client.subscriptions.some((sub) => sub.name === OBSERVATION_LIST)).toBe(false);
  });

  it('a workspace registered after startup still gets its pending request served', async () => {
    const client = fakeClient();
    const { handle, onDrain } = startWith(client);
    client.snapshot(['/a']);
    onDrain.mockClear();

    // The workspace is registered later, and its request was already pending when its watch starts.
    client.snapshot(['/a', '/registered-later']);
    client.pending('/registered-later', [{ _id: 'req-pre-existing' }]);

    expect(onDrain).toHaveBeenCalledTimes(1);
    await handle.stop();
  });

  it('the first membership snapshot triggers one startup drain, and later snapshots do not', async () => {
    const client = fakeClient();
    const { handle, onDrain } = startWith(client);

    client.snapshot(['/a']);
    client.snapshot(['/a', '/b']);
    client.snapshot(['/b']);

    expect(onDrain).toHaveBeenCalledTimes(1);
    await handle.stop();
  });
});
