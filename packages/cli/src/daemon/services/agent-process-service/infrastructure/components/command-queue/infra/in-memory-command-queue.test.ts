import { describe, expect, it } from 'vitest';

import { createCommandQueue } from '../index.js';

describe('InMemoryCommandQueue', () => {
  it('does not receive the next message of a group that has an unexpired lease', async () => {
    const queue = createCommandQueue<string>({ now: () => 1_000 });
    await queue.sendMessage({ messageGroupId: 'g', body: 'first' });
    await queue.sendMessage({ messageGroupId: 'g', body: 'second' });
    await queue.sendMessage({ messageGroupId: 'other', body: 'other-1' });

    const received = await queue.receiveMessages({
      maxNumberOfMessages: 10,
      visibilityTimeoutMs: 100,
    });
    expect(received.map((message) => message.body)).toEqual(['first', 'other-1']);

    expect(
      await queue.receiveMessages({ maxNumberOfMessages: 10, visibilityTimeoutMs: 100 })
    ).toEqual([]);

    await queue.deleteMessage(received[0]!.receiptHandle);
    const [second] = await queue.receiveMessages({
      maxNumberOfMessages: 10,
      visibilityTimeoutMs: 100,
    });
    expect(second?.body).toBe('second');
  });

  it('keeps the group busy while a lease renewal extends the expiry', async () => {
    let now = 1_000;
    const queue = createCommandQueue<string>({ now: () => now });
    await queue.sendMessage({ messageGroupId: 'g', body: 'first' });
    await queue.sendMessage({ messageGroupId: 'g', body: 'second' });

    const [first] = await queue.receiveMessages({
      maxNumberOfMessages: 10,
      visibilityTimeoutMs: 100,
    });
    expect(first).toMatchObject({ body: 'first', visibilityExpiresAt: 1_100 });

    now = 1_050;
    await queue.changeMessageVisibility(first!.receiptHandle, 100);

    // The original lease ended at 1_100. The renewal holds the group busy until 1_150.
    now = 1_100;
    expect(
      await queue.receiveMessages({ maxNumberOfMessages: 10, visibilityTimeoutMs: 100 })
    ).toEqual([]);

    now = 1_151;
    const reClaimed = await queue.receiveMessages({
      maxNumberOfMessages: 10,
      visibilityTimeoutMs: 100,
    });
    expect(reClaimed).toHaveLength(1);
    expect(reClaimed[0]).toMatchObject({ body: 'first', receiveCount: 2 });
  });

  it('re-claims a message with receiveCount + 1 after its lease expires', async () => {
    let now = 1_000;
    const queue = createCommandQueue<string>({ now: () => now });
    await queue.sendMessage({ messageGroupId: 'g', body: 'first' });
    await queue.sendMessage({ messageGroupId: 'g', body: 'second' });

    const [first] = await queue.receiveMessages({
      maxNumberOfMessages: 10,
      visibilityTimeoutMs: 100,
    });
    expect(first).toMatchObject({ body: 'first', receiveCount: 1 });

    now = 1_101;
    const reClaimed = await queue.receiveMessages({
      maxNumberOfMessages: 10,
      visibilityTimeoutMs: 100,
    });
    expect(reClaimed).toHaveLength(1);
    expect(reClaimed[0]).toMatchObject({ body: 'first', receiveCount: 2 });
  });
});
