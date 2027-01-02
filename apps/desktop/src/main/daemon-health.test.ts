import { describe, expect, it, vi } from 'vitest';

import { createDaemonHealthProbe } from './daemon-health';

const URL = 'http://127.0.0.1:18765';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('createDaemonHealthProbe', () => {
  it('reads version and pid from a matching health body', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ status: 'ok', service: 'v2-local-web', version: '1.187.1', pid: 4242 })
    );
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    const health = await probe.probe(URL);

    expect(health).toEqual({
      reachable: true,
      serviceMatched: true,
      version: '1.187.1',
      pid: 4242,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      `${URL}/health`,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('reads a legacy health body without version and pid', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ status: 'ok', service: 'v2-local-web' }));
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe(URL)).resolves.toEqual({
      reachable: true,
      serviceMatched: true,
      version: null,
      pid: null,
    });
  });

  it('marks another service as reachable but not matched', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ status: 'ok', service: 'other' }));
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe(URL)).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('treats a non-200 response as unreadable', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 500 }));
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe(URL)).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('treats invalid JSON as unreadable', async () => {
    const fetchImpl = vi.fn(async () => new Response('not json', { status: 200 }));
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe(URL)).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('treats a malformed body as unreadable', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ status: 'nope' }));
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe(URL)).resolves.toEqual({
      reachable: true,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('reports an unreachable daemon when the request rejects', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe(URL)).resolves.toEqual({
      reachable: false,
      serviceMatched: false,
      version: null,
      pid: null,
    });
  });

  it('reports an unreachable daemon for a URL with no health route', async () => {
    const fetchImpl = vi.fn();
    const probe = createDaemonHealthProbe({ fetchImpl: fetchImpl as unknown as typeof fetch });

    await expect(probe.probe('not a url')).resolves.toEqual({
      reachable: false,
      serviceMatched: false,
      version: null,
      pid: null,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
