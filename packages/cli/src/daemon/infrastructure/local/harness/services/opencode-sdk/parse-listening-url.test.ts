import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { LISTENING_URL_RE, toHostBaseUrl, waitForListeningUrl } from './parse-listening-url.js';

function makeFakeChild(pid = 4321): ChildProcess {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const child = new EventEmitter() as EventEmitter & ChildProcess;
  Object.defineProperty(child, 'pid', { value: pid });
  (child as unknown as { stdout: EventEmitter }).stdout = stdout;
  (child as unknown as { stderr: EventEmitter }).stderr = stderr;
  return child as unknown as ChildProcess;
}

describe('waitForListeningUrl', () => {
  describe('LISTENING_URL_RE', () => {
    it('matches the canonical listening line', () => {
      const line = 'opencode server listening on http://127.0.0.1:5678';
      const match = line.match(LISTENING_URL_RE);
      expect(match?.[1]).toBe('http://127.0.0.1:5678');
    });

    it('matches with trailing punctuation (stripped)', () => {
      const line = 'opencode server listening on http://127.0.0.1:5678.';
      const match = line.match(LISTENING_URL_RE);
      expect(match?.[1]).toBe('http://127.0.0.1:5678');
    });

    it('matches the V2 listening line without the opencode prefix', () => {
      const line = 'server listening on http://127.0.0.1:4096';
      const match = line.match(LISTENING_URL_RE);
      expect(match?.[1]).toBe('http://127.0.0.1:4096');
    });

    it('matches a container server bound to every interface, keeping its port', () => {
      const line = 'server listening on http://0.0.0.0:4096';
      const match = line.match(LISTENING_URL_RE);
      expect(match?.[1]).toBe('http://0.0.0.0:4096');
      expect(new URL(match![1]!).port).toBe('4096');
    });
  });

  describe('waitForListeningUrl', () => {
    it('resolves when stdout emits the listening line', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stdout!.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await expect(promise).resolves.toEqual({ url: 'http://127.0.0.1:5678' });
    });

    it('resolves with the password when the V2 password line follows', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stderr!.emit('data', Buffer.from('server listening on http://127.0.0.1:4096\n'));
      child.stderr!.emit('data', Buffer.from('server password sup3r-s3cret\n'));
      await expect(promise).resolves.toEqual({
        url: 'http://127.0.0.1:4096',
        password: 'sup3r-s3cret',
      });
    });

    it('resolves a container server with its password when it emits the container pair', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stderr!.emit('data', Buffer.from('server listening on http://0.0.0.0:4096\n'));
      child.stderr!.emit('data', Buffer.from('server password pw\n'));
      await expect(promise).resolves.toEqual({ url: 'http://0.0.0.0:4096', password: 'pw' });
    });

    it('resolves when stderr emits the listening line', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stderr!.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await expect(promise).resolves.toEqual({ url: 'http://127.0.0.1:5678' });
    });

    it('ignores unrelated URLs and resolves on the real listening line', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stdout!.emit(
        'data',
        Buffer.from('upgrade available at https://opencode.ai/releases/v1.0\n')
      );
      child.stdout!.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await expect(promise).resolves.toEqual({ url: 'http://127.0.0.1:5678' });
    });

    it('handles URL line split across chunks', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stdout!.emit('data', Buffer.from('opencode server listening on http://127.0.0.'));
      child.stdout!.emit('data', Buffer.from('1:5678\n'));
      await expect(promise).resolves.toEqual({ url: 'http://127.0.0.1:5678' });
    });

    it('rejects with code and signal when child exits during startup', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.emit('exit', 1, null);
      await expect(promise).rejects.toThrow(/exited unexpectedly/);
      await expect(promise).rejects.toThrow(/code=1/);
      await expect(promise).rejects.toThrow(/signal=null/);
    });

    it('rejects with timeout message', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild();
        const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
        const settled = promise.catch((e) => e);
        await vi.advanceTimersByTimeAsync(5001);
        const err = await settled;
        expect(err).toBeInstanceOf(Error);
        expect(err.message).toMatch(/did not print a listening URL/);
      } finally {
        vi.useRealTimers();
      }
    });

    it('cleans up listeners after happy-path resolve', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.stdout!.emit(
        'data',
        Buffer.from('opencode server listening on http://127.0.0.1:5678\n')
      );
      await promise;
      expect(child.stdout!.listenerCount('data')).toBe(0);
      expect(child.listenerCount('exit')).toBe(0);
    });

    it('cleans up listeners after exit rejection', async () => {
      const child = makeFakeChild();
      const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
      child.emit('exit', 1, null);
      await expect(promise).rejects.toThrow(/exited unexpectedly/);
      expect(child.stdout!.listenerCount('data')).toBe(0);
      expect(child.listenerCount('exit')).toBe(0);
    });

    it('cleans up listeners after timeout rejection', async () => {
      vi.useFakeTimers();
      try {
        const child = makeFakeChild();
        const promise = waitForListeningUrl(child, { timeoutMs: 5000 });
        const settled = promise.catch((e) => e);
        await vi.advanceTimersByTimeAsync(5001);
        await settled;
        expect(child.stdout!.listenerCount('data')).toBe(0);
        expect(child.listenerCount('exit')).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('toHostBaseUrl', () => {
  it('rewrites a container listening URL to the published loopback port', () => {
    expect(toHostBaseUrl('http://0.0.0.0:4096', 54321)).toBe('http://127.0.0.1:54321');
  });

  it('keeps the path of a container listening URL', () => {
    expect(toHostBaseUrl('http://0.0.0.0:4096/v1', 54321)).toBe('http://127.0.0.1:54321/v1');
  });

  it('rewrites a host listening URL the same way', () => {
    expect(toHostBaseUrl('http://127.0.0.1:5678', 54321)).toBe('http://127.0.0.1:54321');
  });
});
