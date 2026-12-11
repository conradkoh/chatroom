import { describe, expect, it } from 'vitest';

import { MountNotReadyError, readWhenMountSettles } from './mount-read.js';

describe('readWhenMountSettles', () => {
  it('returns the first successful read', async () => {
    await expect(readWhenMountSettles(() => 'ready')).resolves.toBe('ready');
  });

  it('retries a not-ready read until the mount settles', async () => {
    let attempts = 0;

    const value = await readWhenMountSettles(
      () => {
        attempts += 1;
        if (attempts < 3) throw new MountNotReadyError('not ready');
        return 'ready';
      },
      { intervalMs: 5 }
    );

    expect(value).toBe('ready');
    expect(attempts).toBe(3);
  });

  it('propagates another error on the first attempt', async () => {
    let attempts = 0;

    await expect(
      readWhenMountSettles(() => {
        attempts += 1;
        throw new Error('a real failure');
      })
    ).rejects.toThrow('a real failure');
    expect(attempts).toBe(1);
  });

  it('rethrows the last not-ready error when the deadline expires', async () => {
    let attempts = 0;

    await expect(
      readWhenMountSettles(
        () => {
          attempts += 1;
          throw new MountNotReadyError('still empty');
        },
        { timeoutMs: 20, intervalMs: 5 }
      )
    ).rejects.toThrow('still empty');
    expect(attempts).toBeGreaterThan(1);
  });
});
