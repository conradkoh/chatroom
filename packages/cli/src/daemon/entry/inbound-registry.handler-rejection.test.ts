import type { ConvexClient } from 'convex/browser';
import { getFunctionName } from 'convex/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createPendingRowHandlerSlots,
  startAllInboundSources,
  type InboundRegistryDeps,
  type PendingRowHandlerSlots,
} from './inbound-registry.js';
import { api } from '../../api.js';
import { createInboundHandlerSlot } from '../inbound/handler-slot.js';
import { createWorkspaceMembershipFeed } from '../inbound/state-feed/workspace-membership-feed.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

type WatchCallback = (value: unknown) => void;

type Watch = {
  name: string;
  args: Record<string, unknown>;
  callback: WatchCallback;
};

/**
 * Convex port fake. Records every watch by query name and arguments so the test can push a pending
 * row into the real source; every mutation/query returns null.
 */
function createWsClient() {
  const watches: Watch[] = [];
  const wsClient = {
    onUpdate: vi.fn((ref: unknown, args: Record<string, unknown>, callback: WatchCallback) => {
      watches.push({ name: getFunctionName(ref as never), args, callback });
      return vi.fn();
    }),
    mutation: vi.fn(async () => null),
    query: vi.fn(async () => null),
  } as unknown as ConvexClient;

  const push = (name: string, value: unknown, args?: Record<string, unknown>): void => {
    for (const watch of watches) {
      if (watch.name !== name) continue;
      if (args !== undefined && Object.entries(args).some(([key, v]) => watch.args[key] !== v))
        continue;
      watch.callback(value);
    }
  };

  return {
    wsClient,
    pushPendingFileTreeRequest: (value: unknown) =>
      push(getFunctionName(api.workspaceFiles.getPendingFileTreeRequests as never), value),
    pushMembership: (workingDirs: string[]) =>
      push(
        getFunctionName(api.workspaces.listRegisteredWorkingDirsForMachine as never),
        workingDirs
      ),
    pushPendingGitRequest: (workingDir: string, value: unknown) =>
      push(getFunctionName(api.workspaces.getPendingRequestsForWorkspace as never), value, {
        workingDir,
      }),
  };
}

function deps(
  wsClient: ConvexClient,
  pendingRowSlots: PendingRowHandlerSlots
): InboundRegistryDeps {
  return {
    wsClient,
    workspaceMembershipFeed: createWorkspaceMembershipFeed({
      wsClient,
      sessionId: 'session-test',
      machineId: 'machine-test',
    }),
    sessionId: 'session-test',
    machineId: 'machine-test',
    commandHandlerSlot: createInboundHandlerSlot(),
    pendingRowSlots,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('startAllInboundSources: handler rejections', () => {
  it('logs a rejected pending-row handler once and does not raise an unhandled rejection', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    const { wsClient, pushPendingFileTreeRequest } = createWsClient();
    const pendingRowSlots = createPendingRowHandlerSlots();
    pendingRowSlots.fileTreeRequest.set(async () => {
      throw new Error('handler boom');
    });

    try {
      const registry = startAllInboundSources(deps(wsClient, pendingRowSlots));
      pushPendingFileTreeRequest([
        { _id: 'req-1', workingDir: '/workspace/a', force: false, updatedAt: 1 },
      ]);
      await tick();

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] inbound file-tree-request handler failed: handler boom'
      );
      expect(unhandled).not.toHaveBeenCalled();
      await registry.stopAll();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('stays silent for a pending-row nudge while its slot is unset', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { wsClient, pushPendingFileTreeRequest } = createWsClient();
    const pendingRowSlots = createPendingRowHandlerSlots();

    const registry = startAllInboundSources(deps(wsClient, pendingRowSlots));
    pushPendingFileTreeRequest([
      { _id: 'req-1', workingDir: '/workspace/a', force: false, updatedAt: 1 },
    ]);
    await tick();

    expect(warnSpy).not.toHaveBeenCalled();
    await registry.stopAll();
  });

  it('routes a pending git request to the injected git-request slot handler', async () => {
    const { wsClient, pushMembership, pushPendingGitRequest } = createWsClient();
    const pendingRowSlots = createPendingRowHandlerSlots();
    const handler = vi.fn(async () => {});
    pendingRowSlots.gitRequest.set(handler);

    const registry = startAllInboundSources(deps(wsClient, pendingRowSlots));
    pushMembership(['/workspace/a']);
    pushPendingGitRequest('/workspace/a', [{ _id: 'git_req_1' }]);
    await tick();

    expect(handler).toHaveBeenCalledTimes(2);
    await registry.stopAll();
  });
});
