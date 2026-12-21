import type { ConvexClient } from 'convex/browser';
import { describe, expect, it, vi } from 'vitest';

import { startConvexSubscription, type ConvexSubscriptionDef } from './convex-subscription.js';
import { api } from '../../../api.js';
import type { InboundSourceHandle } from '../contract.js';

type CapturedWatch = {
  onValue: (raw: unknown) => void;
  onError: (error: Error) => void;
};

/** Convex port fake: captures the `onUpdate` callbacks and one unsubscribe spy. */
function createFakeWsClient() {
  const watches: CapturedWatch[] = [];
  const unsubscribe = vi.fn();
  const onUpdate = vi.fn(
    (
      _query: unknown,
      _args: unknown,
      onValue: (raw: unknown) => void,
      onError: (error: Error) => void
    ) => {
      watches.push({ onValue, onError });
      return unsubscribe;
    }
  );
  return {
    wsClient: { onUpdate } as unknown as Pick<ConvexClient, 'onUpdate'>,
    onUpdate,
    unsubscribe,
    watches,
  };
}

const DEF: ConvexSubscriptionDef<{ rows: string[] }> = {
  name: 'test-feed',
  query: api.daemon.taskStatus.listActive,
  args: { sessionId: 'session-1', machineId: 'machine-1' },
  parse: (raw) => ({ rows: raw as string[] }),
};

describe('startConvexSubscription', () => {
  it('watches def.query with def.args and forwards the parsed payload', () => {
    const { wsClient, onUpdate, watches } = createFakeWsClient();
    const onPayload = vi.fn();

    startConvexSubscription({ wsClient, def: DEF, onPayload });

    expect(onUpdate).toHaveBeenCalledWith(
      api.daemon.taskStatus.listActive,
      DEF.args,
      expect.any(Function),
      expect.any(Function)
    );
    watches[0]!.onValue(['a']);
    expect(onPayload).toHaveBeenCalledWith({ rows: ['a'] });
  });

  it('warns on a parse throw, skips the payload, and processes a later valid payload', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, watches } = createFakeWsClient();
      const onPayload = vi.fn();
      startConvexSubscription({
        wsClient,
        def: {
          ...DEF,
          parse: (raw) => {
            if (!Array.isArray(raw)) throw new Error('Invalid payload');
            return { rows: raw as string[] };
          },
        },
        onPayload,
      });

      watches[0]!.onValue('not-an-array');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[inbound:test-feed] subscription error: Invalid payload')
      );
      expect(onPayload).not.toHaveBeenCalled();

      watches[0]!.onValue(['a']);
      expect(onPayload).toHaveBeenCalledWith({ rows: ['a'] });
    } finally {
      warn.mockRestore();
    }
  });

  it('drops a payload when parse returns null without warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, watches } = createFakeWsClient();
      const onPayload = vi.fn();
      startConvexSubscription({
        wsClient,
        def: { ...DEF, parse: () => null },
        onPayload,
      });

      watches[0]!.onValue(['a']);
      expect(onPayload).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('suppresses an identical snapshot key and forwards a changed key', () => {
    const { wsClient, watches } = createFakeWsClient();
    const onPayload = vi.fn();
    startConvexSubscription({
      wsClient,
      def: { ...DEF, snapshotKey: (payload) => JSON.stringify(payload.rows) },
      onPayload,
    });

    watches[0]!.onValue(['a']);
    watches[0]!.onValue(['a']);
    watches[0]!.onValue(['b']);
    expect(onPayload).toHaveBeenCalledTimes(2);
    expect(onPayload).toHaveBeenNthCalledWith(1, { rows: ['a'] });
    expect(onPayload).toHaveBeenNthCalledWith(2, { rows: ['b'] });
  });

  it('warns on a watch error and keeps delivering later payloads', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, watches } = createFakeWsClient();
      const onPayload = vi.fn();
      startConvexSubscription({ wsClient, def: DEF, onPayload });

      watches[0]!.onError(new Error('socket closed'));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('[inbound:test-feed] subscription error: socket closed')
      );

      watches[0]!.onValue(['a']);
      expect(onPayload).toHaveBeenCalledWith({ rows: ['a'] });
    } finally {
      warn.mockRestore();
    }
  });

  it('stops once, and ignores late callbacks after stop', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { wsClient, unsubscribe, watches } = createFakeWsClient();
      const onPayload = vi.fn();
      const handle: InboundSourceHandle = startConvexSubscription({
        wsClient,
        def: DEF,
        onPayload,
      });

      handle.stop();
      handle.stop();
      expect(unsubscribe).toHaveBeenCalledTimes(1);

      watches[0]!.onValue(['late']);
      watches[0]!.onError(new Error('late error'));
      expect(onPayload).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
