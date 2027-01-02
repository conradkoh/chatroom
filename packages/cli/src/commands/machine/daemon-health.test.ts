import { describe, expect, it, vi } from 'vitest';

import { probeDaemonHealth, waitForWorkerHealth } from './daemon-health.js';

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as unknown as Response;
}

describe('probeDaemonHealth', () => {
  it('reads version and pid from an ok health response', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ status: 'ok', service: 'v2-local-web', version: '1.187.1', pid: 4821 })
    );

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: true,
      serviceMatched: true,
      version: '1.187.1',
      pid: 4821,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://127.0.0.1:18765/health',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('accepts a legacy body without version and pid', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ status: 'ok', service: 'v2-local-web' }));

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: true,
      serviceMatched: true,
      version: null,
      pid: null,
    });
  });

  it('matches another service as reachable without a service match', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ status: 'ok', service: 'something-else', version: '9.9.9', pid: 1 })
    );

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: '9.9.9',
      pid: 1,
    });
  });

  it('treats a non-2xx response as reachable without a service match', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'nope' }, false));

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('treats malformed JSON as reachable without a service match', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new Error('bad json');
      },
    }));

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('reports unreachable on a network error', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    });

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: false,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('reports unreachable when the request times out', async () => {
    const fetchImpl = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );

    await expect(
      probeDaemonHealth('http://127.0.0.1:18765', {
        timeoutMs: 10,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })
    ).resolves.toEqual({
      reachable: false,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });
});

describe('waitForWorkerHealth', () => {
  function fakeClock(start = 1_000): {
    now: () => number;
    sleep: (ms: number) => Promise<void>;
  } {
    let clock = start;
    return {
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
    };
  }

  it('resolves true when the health body reports the worker pid', async () => {
    const clock = fakeClock();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ status: 'ok', service: 'v2-local-web', version: '1.187.1', pid: 501 })
    );

    await expect(
      waitForWorkerHealth({
        url: 'http://127.0.0.1:18765/health',
        workerPid: 501,
        timeoutMs: 1_000,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        now: clock.now,
        sleep: clock.sleep,
      })
    ).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('resolves false when the health body reports another pid', async () => {
    const clock = fakeClock();
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ status: 'ok', service: 'v2-local-web', version: '1.187.1', pid: 999 })
    );

    await expect(
      waitForWorkerHealth({
        url: 'http://127.0.0.1:18765/health',
        workerPid: 501,
        timeoutMs: 250,
        pollMs: 100,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        now: clock.now,
        sleep: clock.sleep,
      })
    ).resolves.toBe(false);
    expect(clock.now()).toBeGreaterThanOrEqual(1_250);
  });

  it('resolves false after the timeout when health is unreachable', async () => {
    const clock = fakeClock();
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED');
    });

    await expect(
      waitForWorkerHealth({
        url: 'http://127.0.0.1:18765/health',
        workerPid: 501,
        timeoutMs: 100,
        pollMs: 25,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        now: clock.now,
        sleep: clock.sleep,
      })
    ).resolves.toBe(false);
  });
});
