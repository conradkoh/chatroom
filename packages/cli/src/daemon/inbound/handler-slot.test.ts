import { describe, expect, it, vi } from 'vitest';

import { createInboundHandlerSlot } from './handler-slot.js';

const INPUT = { type: 'command.received', commandId: 'cmd-1' };

describe('InboundHandlerSlot readiness', () => {
  it('is ready only while a handler is set, and ready listeners fire on set', () => {
    const slot = createInboundHandlerSlot<typeof INPUT>();
    expect(slot.readiness.isReady()).toBe(false);
    const listener = vi.fn();
    const off = slot.readiness.onReady(listener);
    slot.set(vi.fn(async () => {}));
    expect(slot.readiness.isReady()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    slot.clear();
    expect(slot.readiness.isReady()).toBe(false);
    off();
    slot.set(vi.fn(async () => {}));
    expect(listener).toHaveBeenCalledTimes(1); // unsubscribed listeners are not called
  });
});

describe('InboundHandlerSlot.dispatch', () => {
  it('rejects instead of resolving when no handler is set', async () => {
    const slot = createInboundHandlerSlot<typeof INPUT>();
    await expect(slot.dispatch(INPUT)).rejects.toThrow(/not registered/);
  });

  it('passes the input to the set handler', async () => {
    const slot = createInboundHandlerSlot<typeof INPUT>();
    const handler = vi.fn(async () => {});
    slot.set(handler);
    await slot.dispatch(INPUT);
    expect(handler).toHaveBeenCalledWith(INPUT);
  });
});
