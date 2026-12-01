/**
 * Codex model catalog adapter — pure projection plus full child transcript and
 * lifecycle tests.
 *
 * The only substituted seam is the injected `spawn` process port: a fake child
 * built from an EventEmitter with PassThrough stdio. No adapter-internal
 * function is mocked, and no real Codex child, network, login or turn runs.
 */

import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  expandCodexSdkModelCatalog,
  fetchCodexSdkModelCatalog,
  type CodexCatalogModel,
} from './codex-sdk-model-catalog.js';
import { getVersion } from '../../../../../../version.js';

// ─── Fake child fixture ──────────────────────────────────────────────────────

interface FakeChild extends EventEmitter {
  pid: number;
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
  killSignals: string[];
  /** Every line the adapter wrote to stdin, parsed. */
  requests: Record<string, unknown>[];
  /** Raw writes in order, for ordering assertions. */
  writes: string[];
}

interface FakeChildOptions {
  /** Emit `exit` synchronously on this signal. Defaults to SIGTERM. */
  exitOnSignal?: string | null;
  /** Drop one stdio stream to simulate a non-piped spawn. */
  missingStream?: 'stdin' | 'stdout' | 'stderr';
}

function createFakeChild(options: FakeChildOptions = {}): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4_242;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killSignals = [];
  child.requests = [];
  child.writes = [];
  child.kill = vi.fn((signal?: string) => {
    const name = signal ?? 'SIGTERM';
    child.killSignals.push(name);
    if (options.exitOnSignal === null) return true;
    if ((options.exitOnSignal ?? 'SIGTERM') === name) {
      child.emit('exit', null, name);
    }
    return true;
  });

  if (options.missingStream === 'stdin') {
    (child as unknown as { stdin: null }).stdin = null;
  } else if (options.missingStream === 'stdout') {
    (child as unknown as { stdout: null }).stdout = null;
  } else if (options.missingStream === 'stderr') {
    (child as unknown as { stderr: null }).stderr = null;
  }

  let buffered = '';
  child.stdin?.on('data', (chunk: Buffer) => {
    buffered += chunk.toString('utf8');
    let newline = buffered.indexOf('\n');
    while (newline !== -1) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      if (line.trim()) {
        child.writes.push(line);
        child.requests.push(JSON.parse(line) as Record<string, unknown>);
      }
      newline = buffered.indexOf('\n');
    }
  });
  return child;
}

function respond(child: FakeChild, id: unknown, result: unknown): void {
  child.stdout.write(`${JSON.stringify({ id, result })}\n`);
}

function respondError(child: FakeChild, id: unknown, error: unknown): void {
  child.stdout.write(`${JSON.stringify({ id, error })}\n`);
}

/** Standard success handler: initialize + one model/list page. */
function serveModels(child: FakeChild, records: CodexCatalogModel[]): void {
  child.stdin.on('data', () => {});
  const handler = (request: Record<string, unknown>) => {
    if (request.method === 'initialize') {
      respond(child, request.id, {});
    } else if (request.method === 'model/list') {
      respond(child, request.id, { data: records, nextCursor: null });
    }
  };
  const originalPush = child.requests.push.bind(child.requests);
  child.requests.push = ((request: Record<string, unknown>) => {
    handler(request);
    return originalPush(request);
  }) as typeof child.requests.push;
}

function spawnPort(child: FakeChild) {
  return { spawn: vi.fn(() => child) as never };
}

const STREAM_NAMES = ['stdin', 'stdout', 'stderr'] as const;
type StreamName = (typeof STREAM_NAMES)[number];

/** The streams that actually exist on the fake child, in declaration order. */
function survivingStreams(child: FakeChild, missing?: StreamName): PassThrough[] {
  return STREAM_NAMES.filter((name) => name !== missing).map((name) => child[name]);
}

/**
 * Assert teardown released every adapter-owned resource: the surviving pipes
 * are destroyed, stdin was ended, and the adapter's listeners were removed.
 * The fixture's own stdin data listener is intentionally not asserted on.
 */
function expectReleased(child: FakeChild, missing?: StreamName): void {
  expect(child.listenerCount('exit')).toBe(0);
  expect(child.listenerCount('close')).toBe(0);
  expect(child.listenerCount('error')).toBe(0);
  if (missing !== 'stdout') {
    expect(child.stdout.listenerCount('data')).toBe(0);
    expect(child.stdout.listenerCount('end')).toBe(0);
    expect(child.stdout.listenerCount('error')).toBe(0);
  }
  if (missing !== 'stdin') {
    expect(child.stdin.listenerCount('error')).toBe(0);
    expect(child.stdin.writableEnded).toBe(true);
  }
  if (missing !== 'stderr') {
    expect(child.stderr.listenerCount('data')).toBe(0);
    expect(child.stderr.listenerCount('error')).toBe(0);
  }
  for (const stream of survivingStreams(child, missing)) {
    expect(stream.destroyed).toBe(true);
  }
}

/** The valid final page the adapter would otherwise publish as `openai/future-codex`. */
function finalPageLine(id: unknown): string {
  return JSON.stringify({
    id,
    result: {
      data: [{ model: 'future-codex', hidden: false, supportedReasoningEfforts: [] }],
      nextCursor: null,
    },
  });
}

const FINAL_PAGE_RECORD: CodexCatalogModel = {
  model: 'future-codex',
  hidden: false,
  supportedReasoningEfforts: [],
};

const FUTURE_RECORD: CodexCatalogModel = {
  model: 'future-codex',
  hidden: false,
  supportedReasoningEfforts: [
    { reasoningEffort: 'high' },
    { reasoningEffort: 'ultra' },
    { reasoningEffort: 'low' },
    { reasoningEffort: 'none' },
  ],
};

const FUTURE_EXPECTED = [
  'future-codex',
  'future-codex[reasoning=low]',
  'future-codex[reasoning=high]',
];

const FUTURE_PREFIXED = [
  'openai/future-codex',
  'openai/future-codex[reasoning=low]',
  'openai/future-codex[reasoning=high]',
];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ─── Pure projection ─────────────────────────────────────────────────────────

describe('expandCodexSdkModelCatalog', () => {
  it('projects an unknown future model from `model`, not display/id, with advertised efforts', () => {
    expect(expandCodexSdkModelCatalog([FUTURE_RECORD])).toEqual(FUTURE_EXPECTED);
  });

  it('skips hidden records', () => {
    expect(
      expandCodexSdkModelCatalog([
        { ...FUTURE_RECORD, hidden: true },
        { model: 'visible', hidden: false, supportedReasoningEfforts: [] },
      ])
    ).toEqual(['visible']);
  });

  it('emits only the plain id for empty or unknown-only efforts', () => {
    expect(
      expandCodexSdkModelCatalog([
        { model: 'no-efforts', hidden: false, supportedReasoningEfforts: [] },
        {
          model: 'unknown-only',
          hidden: false,
          supportedReasoningEfforts: [{ reasoningEffort: 'turbo' }],
        },
      ])
    ).toEqual(['no-efforts', 'unknown-only']);
  });

  it('never synthesizes none, ultra, minimal or persistent', () => {
    const expanded = expandCodexSdkModelCatalog([
      {
        model: 'm',
        hidden: false,
        supportedReasoningEfforts: [
          { reasoningEffort: 'none' },
          { reasoningEffort: 'ultra' },
          { reasoningEffort: 'minimal' },
          { reasoningEffort: 'persistent' },
        ],
      },
    ]);
    expect(expanded).toEqual(['m']);
    expect(expanded).not.toContain('m[reasoning=none]');
    expect(expanded).not.toContain('m[reasoning=ultra]');
  });

  it('orders efforts by the repository vocabulary, ignoring protocol defaults', () => {
    expect(
      expandCodexSdkModelCatalog([
        {
          model: 'ordered',
          hidden: false,
          // Deliberately unsorted, with unknown extras and no default field consumed.
          supportedReasoningEfforts: [
            { reasoningEffort: 'max' },
            { reasoningEffort: 'low' },
            { reasoningEffort: 'xhigh' },
            { reasoningEffort: 'medium' },
            { reasoningEffort: 'high' },
          ],
        },
      ])
    ).toEqual([
      'ordered',
      'ordered[reasoning=low]',
      'ordered[reasoning=medium]',
      'ordered[reasoning=high]',
      'ordered[reasoning=xhigh]',
      'ordered[reasoning=max]',
    ]);
  });

  it('deduplicates duplicate records and duplicate efforts preserving first occurrence', () => {
    expect(
      expandCodexSdkModelCatalog([
        FUTURE_RECORD,
        FUTURE_RECORD,
        {
          model: 'future-codex',
          hidden: false,
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'low' }],
        },
      ])
    ).toEqual(FUTURE_EXPECTED);
  });
});

// ─── Fetch: protocol, validation, bounds, lifecycle ──────────────────────────

describe('fetchCodexSdkModelCatalog', () => {
  it('spawns the exact executable, args and options, and prefixes once', async () => {
    const child = createFakeChild();
    serveModels(child, [FUTURE_RECORD]);
    const port = spawnPort(child);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', port)).resolves.toEqual(
      FUTURE_PREFIXED
    );
    expect(port.spawn).toHaveBeenCalledWith(
      '/bundled/codex',
      ['app-server', '--listen', 'stdio://'],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      }
    );
  });

  it('does not double-prefix an already provider-prefixed model id', async () => {
    const child = createFakeChild();
    serveModels(child, [
      { model: 'openai/future-codex', hidden: false, supportedReasoningEfforts: [] },
    ]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual([
      'openai/future-codex',
    ]);
  });

  it('performs initialize → initialized → model/list with the runtime version', async () => {
    const child = createFakeChild();
    serveModels(child, [FUTURE_RECORD]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));

    expect(child.requests.map((request) => request.method)).toEqual([
      'initialize',
      'initialized',
      'model/list',
    ]);
    expect(child.requests[0]).toEqual({
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'chatroom', title: 'Chatroom', version: getVersion() },
        capabilities: null,
      },
    });
    expect(child.requests[1]).toEqual({ method: 'initialized' });
    expect(child.requests[2]).toEqual({
      id: 2,
      method: 'model/list',
      params: { limit: 100, includeHidden: false },
    });
  });

  it('paginates with the opaque cursor and never sends modelProvider', async () => {
    const child = createFakeChild();
    const seenParams: unknown[] = [];
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        seenParams.push(request.params);
        const params = request.params as { cursor?: string };
        if (!params.cursor) {
          respond(child, request.id, {
            data: [{ model: 'page-one', hidden: false, supportedReasoningEfforts: [] }],
            nextCursor: 'cursor-1',
          });
        } else {
          respond(child, request.id, {
            data: [{ model: 'page-two', hidden: false, supportedReasoningEfforts: [] }],
            nextCursor: null,
          });
        }
      }
      return 0;
    }) as typeof child.requests.push;
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual([
      'openai/page-one',
      'openai/page-two',
    ]);
    expect(seenParams).toEqual([
      { limit: 100, includeHidden: false },
      { limit: 100, includeHidden: false, cursor: 'cursor-1' },
    ]);
    for (const params of seenParams) {
      expect(params).not.toHaveProperty('modelProvider');
    }
  });

  it('handles chunked multibyte UTF-8, coalesced lines, blank lines and unsolicited messages', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') {
        const payload = Buffer.from(
          `${JSON.stringify({ id: request.id, result: {} })}\n\n` +
            `${JSON.stringify({ method: 'server/notification', params: {} })}\n`
        );
        // Split in the middle of a multibyte character and coalesce the rest.
        const splitAt = payload.indexOf(Buffer.from('é')) + 1;
        child.stdout.write(payload.subarray(0, splitAt));
        child.stdout.write(payload.subarray(splitAt));
      } else if (request.method === 'model/list') {
        const payload = Buffer.from(
          `${JSON.stringify({ id: 999, result: { data: [], nextCursor: null } })}\n` +
            `${JSON.stringify({
              id: request.id,
              result: {
                data: [
                  {
                    model: 'modèle-futur',
                    hidden: false,
                    supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
                    extraUnknownField: true,
                  },
                ],
                nextCursor: null,
              },
            })}\n`
        );
        const splitAt = payload.indexOf(Buffer.from('è')) + 1;
        child.stdout.write(payload.subarray(0, splitAt));
        child.stdout.write(payload.subarray(splitAt));
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual([
      'openai/modèle-futur',
      'openai/modèle-futur[reasoning=high]',
    ]);
  });

  it.each([
    ['malformed JSON', 'not-json\n', 'protocol'],
    ['non-object response', `${JSON.stringify({ id: 2, result: 7 })}\n`, 'protocol'],
    [
      'invalid model id (empty)',
      `${JSON.stringify({ id: 2, result: { data: [{ model: '', hidden: false, supportedReasoningEfforts: [] }], nextCursor: null } })}\n`,
      'validation',
    ],
    [
      'invalid model id (untrimmed)',
      `${JSON.stringify({ id: 2, result: { data: [{ model: ' padded', hidden: false, supportedReasoningEfforts: [] }], nextCursor: null } })}\n`,
      'validation',
    ],
    [
      'invalid model id (brackets)',
      `${JSON.stringify({ id: 2, result: { data: [{ model: 'bad[id]', hidden: false, supportedReasoningEfforts: [] }], nextCursor: null } })}\n`,
      'validation',
    ],
    [
      'invalid hidden flag',
      `${JSON.stringify({ id: 2, result: { data: [{ model: 'm', hidden: 'no', supportedReasoningEfforts: [] }], nextCursor: null } })}\n`,
      'validation',
    ],
    [
      'invalid efforts array',
      `${JSON.stringify({ id: 2, result: { data: [{ model: 'm', hidden: false, supportedReasoningEfforts: 'high' }], nextCursor: null } })}\n`,
      'validation',
    ],
    [
      'invalid effort entry',
      `${JSON.stringify({ id: 2, result: { data: [{ model: 'm', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 1 }] }], nextCursor: null } })}\n`,
      'validation',
    ],
    [
      'invalid nextCursor type',
      `${JSON.stringify({ id: 2, result: { data: [], nextCursor: 5 } })}\n`,
      'protocol',
    ],
  ])('fails the whole snapshot on %s', async (_label, responseLine, category) => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') child.stdout.write(responseLine);
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledWith(`[codex-sdk] listModels failed: ${category}`);
  });

  it('fails closed when malformed JSON trails the final response in the same chunk', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        child.stdout.write(`${finalPageLine(request.id)}\nnot-json\n`);
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: protocol');
  });

  it('fails closed when an oversized incomplete line trails the final response', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        child.stdout.write(`${finalPageLine(request.id)}\n${'x'.repeat(1_048_577)}`);
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: limit');
  });

  it('fails closed when trailing stdout pushes the cumulative byte count over the bound', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        child.stdout.write(`${finalPageLine(request.id)}\n${'x'.repeat(2 * 1024 * 1024)}`);
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: limit');
  });

  it.each([
    ['malformed JSON', 'not-json\n', 'protocol'],
    ['an oversized incomplete line', 'x'.repeat(1_048_577), 'limit'],
  ])('fails closed when %s arrives during TERM teardown', async (_label, payload, category) => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.kill = vi.fn((signal?: string) => {
      child.killSignals.push(signal ?? 'SIGTERM');
      if ((signal ?? 'SIGTERM') === 'SIGTERM') {
        child.stdout.write(payload);
        child.emit('exit', null, 'SIGTERM');
      }
      return true;
    });
    serveModels(child, [FINAL_PAGE_RECORD]);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`[codex-sdk] listModels failed: ${category}`);
    expect(child.killSignals).toEqual(['SIGTERM']);
    expectReleased(child);
  });

  it('fails closed when malformed output arrives while waiting for the TERM exit', async () => {
    vi.useFakeTimers();
    const child = createFakeChild({ exitOnSignal: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.kill = vi.fn((signal?: string) => {
      child.killSignals.push(signal ?? 'SIGTERM');
      if ((signal ?? 'SIGTERM') === 'SIGTERM') {
        setTimeout(() => {
          child.stdout.write('not-json\n');
          child.emit('exit', null, 'SIGTERM');
        }, 100);
      }
      return true;
    });
    serveModels(child, [FINAL_PAGE_RECORD]);

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: protocol');
    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(vi.getTimerCount()).toBe(0);
    expectReleased(child);
  });

  it.each([
    ['child error', (child: FakeChild) => child.emit('error', new Error('SECRET_CHILD')), 'spawn'],
    [
      'stdin error',
      (child: FakeChild) => child.stdin.emit('error', new Error('SECRET_STDIN')),
      'stdin',
    ],
    ['child close', (child: FakeChild) => child.emit('close', 0, null), 'exit'],
    ['stdout EOF', (child: FakeChild) => child.stdout.emit('end'), 'exit'],
  ] as const)(
    'fails with the original category when %s follows the final response synchronously',
    async (_label, trigger, category) => {
      const child = createFakeChild();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      child.stdin.on('data', () => {});
      child.requests.push = ((request: Record<string, unknown>) => {
        if (request.method === 'initialize') respond(child, request.id, {});
        if (request.method === 'model/list') {
          respond(child, request.id, { data: [FINAL_PAGE_RECORD], nextCursor: null });
          trigger(child);
        }
        return 0;
      }) as typeof child.requests.push;

      await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
        []
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(`[codex-sdk] listModels failed: ${category}`);
      const logged = warn.mock.calls.map((call) => call.join(' ')).join(' ');
      expect(logged).not.toContain('SECRET');
    }
  );

  it('never logs raw stdout, stderr or external error content', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const marker = 'SECRET_ACCOUNT_MARKER';
    child.stdin.on('data', () => {});
    child.stderr.write(`${marker}\n`);
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') child.stdout.write(`${marker}\n`);
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    const logged = warn.mock.calls.map((call) => call.join(' ')).join(' ');
    expect(logged).toBe('[codex-sdk] listModels failed: protocol');
    expect(logged).not.toContain(marker);
  });

  it('fails on an RPC error for the current id', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') respondError(child, request.id, { code: -1 });
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: rpc');
  });

  it('fails on a repeated cursor', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        respond(child, request.id, { data: [], nextCursor: 'same' });
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('fails on a cyclic cursor', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let page = 0;
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        page += 1;
        respond(child, request.id, { data: [], nextCursor: page === 1 ? 'a' : 'a' });
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('rejects a non-terminal cursor on page 10', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let page = 0;
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        page += 1;
        respond(child, request.id, { data: [], nextCursor: `cursor-${page}` });
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(page).toBe(10);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: cursor');
  });

  it('rejects more than 1,000 raw records', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const records = Array.from({ length: 1_001 }, (_, index) => ({
      model: `model-${index}`,
      hidden: false,
      supportedReasoningEfforts: [],
    }));
    serveModels(child, records);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: limit');
  });

  it('rejects cumulative stdout over 2 MiB', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') {
        respond(child, request.id, {});
        // Blank lines are skipped, so this only exercises the byte bound.
        child.stdout.write('\n'.repeat(2 * 1024 * 1024 + 1));
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('rejects an incomplete line over 1 MiB', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') {
        respond(child, request.id, {});
        child.stdout.write('x'.repeat(1024 * 1024 + 1));
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('rejects a final catalog over 256 KiB', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const records = Array.from({ length: 1_000 }, (_, index) => ({
      model: `m${index}-${'x'.repeat(280)}`,
      hidden: false,
      supportedReasoningEfforts: [],
    }));
    serveModels(child, records);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: limit');
  });

  it('returns [] when every record is hidden (successful zero usable result)', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    serveModels(child, [{ ...FUTURE_RECORD, hidden: true }]);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('fails without publishing partial pages when a later page fails', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let page = 0;
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') {
        page += 1;
        if (page === 1) {
          respond(child, request.id, { data: [FUTURE_RECORD], nextCursor: 'next' });
        } else {
          respondError(child, request.id, { code: -1 });
        }
      }
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('fails when spawn throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const port = {
      spawn: vi.fn(() => {
        throw new Error('ENOENT');
      }) as never,
    };
    await expect(fetchCodexSdkModelCatalog('/missing', port)).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: spawn');
  });

  it('fails on a child error event', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = (() => {
      child.emit('error', new Error('spawn failed'));
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it.each(STREAM_NAMES)(
    'fails when the %s stream is missing, releasing every surviving pipe',
    async (stream) => {
      const child = createFakeChild({ missingStream: stream });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
        []
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: streams');
      expect(child.killSignals).toEqual(['SIGTERM']);
      expectReleased(child, stream);
    }
  );

  it('fails on early EOF while a response is pending', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = (() => {
      child.stdout.end();
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('fails on a broken stdin (EPIPE)', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = (() => {
      child.stdin.emit('error', new Error('EPIPE'));
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
  });

  it('reports protocol and cleanup once when an error path cannot confirm termination', async () => {
    vi.useFakeTimers();
    const child = createFakeChild({ exitOnSignal: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      if (request.method === 'model/list') child.stdout.write('not-json\n');
      return 0;
    }) as typeof child.requests.push;

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(600);
    await expect(promise).resolves.toEqual([]);
    expect(child.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: protocol; cleanup');
    expect(vi.getTimerCount()).toBe(0);
    expectReleased(child);
  });

  it('reports streams and cleanup once when a partial attach cannot confirm exit', async () => {
    vi.useFakeTimers();
    const child = createFakeChild({ missingStream: 'stderr', exitOnSignal: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(600);
    await expect(promise).resolves.toEqual([]);
    expect(child.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: streams; cleanup');
    expect(vi.getTimerCount()).toBe(0);
    expectReleased(child, 'stderr');
  });

  it('times out a stalled initialize with one 6 s deadline and cleans up', async () => {
    vi.useFakeTimers();
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(promise).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: timeout');
    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(vi.getTimerCount()).toBe(0);
    expectReleased(child);
  });

  it('times out a stalled model/list without resetting the deadline per page', async () => {
    vi.useFakeTimers();
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = ((request: Record<string, unknown>) => {
      if (request.method === 'initialize') respond(child, request.id, {});
      return 0;
    }) as typeof child.requests.push;

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(5_000);
    // Still pending: the handshake and list share one deadline.
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toEqual([]);
  });

  it('never publishes a late response after the timeout', async () => {
    vi.useFakeTimers();
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(6_000);
    const result = await promise;
    // Late data arrives after publication; it must not change the result.
    child.stdout.on('error', () => {});
    respond(child, 1, {});
    respond(child, 2, { data: [FUTURE_RECORD], nextCursor: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toEqual([]);
  });

  it('terminates a successful child, ends stdin and releases listeners/timers', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    serveModels(child, [FUTURE_RECORD]);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      FUTURE_PREFIXED
    );
    expect(warn).not.toHaveBeenCalled();
    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(child.stdin.writableEnded).toBe(true);
    expect(child.listenerCount('exit')).toBe(0);
    expect(child.listenerCount('error')).toBe(0);
    expect(child.stdout.listenerCount('data')).toBe(0);
    expect(child.stdout.listenerCount('end')).toBe(0);
    expectReleased(child);
  });

  it('does not treat TERM exit or stdout EOF during teardown as a discovery failure', async () => {
    const child = createFakeChild();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.kill = vi.fn((signal?: string) => {
      child.killSignals.push(signal ?? 'SIGTERM');
      if ((signal ?? 'SIGTERM') === 'SIGTERM') {
        child.stdout.end();
        child.emit('exit', null, 'SIGTERM');
      }
      return true;
    });
    serveModels(child, [FUTURE_RECORD]);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      FUTURE_PREFIXED
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not escalate to SIGKILL when TERM exit arrives during the grace period', async () => {
    vi.useFakeTimers();
    const child = createFakeChild({ exitOnSignal: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.kill = vi.fn((signal?: string) => {
      child.killSignals.push(signal ?? 'SIGTERM');
      if ((signal ?? 'SIGTERM') === 'SIGTERM') {
        setTimeout(() => child.emit('exit', null, 'SIGTERM'), 100);
      }
      return true;
    });
    serveModels(child, [FUTURE_RECORD]);

    const promise = fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toEqual(FUTURE_PREFIXED);
    expect(warn).not.toHaveBeenCalled();
    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('escalates SIGTERM to SIGKILL after the grace period', async () => {
    const child = createFakeChild({ exitOnSignal: 'SIGKILL' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    serveModels(child, [FUTURE_RECORD]);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      FUTURE_PREFIXED
    );
    expect(warn).not.toHaveBeenCalled();
    expect(child.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  it('does not signal a child that already exited', async () => {
    const child = createFakeChild();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    child.stdin.on('data', () => {});
    child.requests.push = (() => {
      child.emit('exit', 1, null);
      return 0;
    }) as typeof child.requests.push;

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(child.killSignals).toEqual([]);
  });

  it('fails discovery when termination cannot be confirmed', async () => {
    const child = createFakeChild({ exitOnSignal: null });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    serveModels(child, [FUTURE_RECORD]);

    await expect(fetchCodexSdkModelCatalog('/bundled/codex', spawnPort(child))).resolves.toEqual(
      []
    );
    expect(child.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(warn).toHaveBeenCalledWith('[codex-sdk] listModels failed: cleanup');
  });
});
