import { describe, expect, it, vi } from 'vitest';

import { InMemoryCommandNotifier } from '../../command-notifier/index.js';
import { CommandQueueConsumer, createCommandQueue } from '../index.js';

describe('CommandQueueConsumer', () => {
  it('dispatches another group while one group is running and keeps order in each group', async () => {
    const queue = createCommandQueue<string>();
    const notifier = new InMemoryCommandNotifier<string>();
    const started: string[] = [];
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const consumer = new CommandQueueConsumer(
      {
        queue,
        notifier,
        dispatch: async (message) => {
          started.push(message.body);
          if (message.body === 'a1') await slowGate;
        },
      },
      { pollIntervalMs: 1, visibilityTimeoutMs: 1_000 }
    );

    await queue.sendMessage({ messageGroupId: 'g-a', body: 'a1' });
    await queue.sendMessage({ messageGroupId: 'g-a', body: 'a2' });
    consumer.start();
    await vi.waitFor(() => expect(started).toEqual(['a1']), { timeout: 1_000 });

    await queue.sendMessage({ messageGroupId: 'g-b', body: 'b1' });
    await vi.waitFor(() => expect(started).toEqual(['a1', 'b1']), { timeout: 1_000 });
    expect(started).not.toContain('a2');

    releaseSlow();
    await vi.waitFor(() => expect(started).toEqual(['a1', 'b1', 'a2']), { timeout: 1_000 });
    await consumer.stop();
  });

  it('publishes the dispatch result on success and omits it on failure', async () => {
    const queue = createCommandQueue<string>();
    const notifier = new InMemoryCommandNotifier<string, { disposition: string }>();
    const seen: { status: string; result: unknown }[] = [];
    notifier.subscribe({}, (event) => {
      seen.push({ status: event.status, result: event.result });
    });
    const consumer = new CommandQueueConsumer<string, { disposition: string }>(
      {
        queue,
        notifier,
        dispatch: async (message) => {
          if (message.body === 'fail') throw new Error('dispatch rejected');
          return { disposition: 'already_started' };
        },
      },
      { pollIntervalMs: 1, visibilityTimeoutMs: 1_000 }
    );

    await queue.sendMessage({ messageGroupId: 'g', body: 'ok' });
    await queue.sendMessage({ messageGroupId: 'g', body: 'fail' });
    consumer.start();
    await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 1_000 });
    await consumer.stop();

    expect(seen).toContainEqual({
      status: 'succeeded',
      result: { disposition: 'already_started' },
    });
    expect(seen).toContainEqual({ status: 'failed', result: undefined });
  });

  it('stop waits for an in-flight dispatch before it resolves', async () => {
    const queue = createCommandQueue<string>();
    const notifier = new InMemoryCommandNotifier<string>();
    const events: string[] = [];
    let releaseDispatch!: () => void;
    const dispatchGate = new Promise<void>((resolve) => {
      releaseDispatch = resolve;
    });
    const consumer = new CommandQueueConsumer(
      {
        queue,
        notifier,
        dispatch: async (message) => {
          events.push(`dispatch-start:${message.body}`);
          await dispatchGate;
          events.push(`dispatch-end:${message.body}`);
        },
      },
      { pollIntervalMs: 1, visibilityTimeoutMs: 1_000 }
    );

    await queue.sendMessage({ messageGroupId: 'g', body: 'a1' });
    consumer.start();
    await vi.waitFor(() => expect(events).toEqual(['dispatch-start:a1']), { timeout: 1_000 });

    const stopping = consumer.stop().then(() => events.push('stop-resolved'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events).toEqual(['dispatch-start:a1']);

    releaseDispatch();
    await stopping;
    expect(events).toEqual(['dispatch-start:a1', 'dispatch-end:a1', 'stop-resolved']);
  });
});
