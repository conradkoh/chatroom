import type { Message } from '@workspace/backend/src/domain/entities/message';
import { getFunctionName } from 'convex/server';
import { Cause, Effect, Layer } from 'effect';
import { afterEach, expect, test, vi } from 'vitest';

import { downloadCompleteMessagesEffect } from './download.js';
import { MessagesFsService, type MessagesFsServiceShape } from './messages-fs-service.js';
import { commandServicesLayerFromDeps } from '../../infrastructure/services/index.js';

const outputDir = '/tmp/complete-test';
const markerId = 'marker';
function message(index: number, overrides: Partial<Message> = {}): Message {
  return {
    _id: index === 0 ? markerId : `message-${index}`,
    _creationTime: index + 1000,
    senderRole: index === 0 ? 'user' : 'prime',
    content: `Message ${index}`,
    type: 'message',
    ...(index === 0 ? { startInNewSession: true } : {}),
    ...overrides,
  } as Message;
}

function harness(
  options: {
    total?: number;
    emptyPage?: boolean;
    stall?: string;
    backward?: boolean;
    nextMarker?: boolean;
    changed?: boolean;
    queryFailure?: boolean;
    fsFailure?: 'message' | 'append' | 'rename' | 'prefix';
    existing?: boolean;
  } = {}
) {
  const files = new Map<string, string>();
  if (options.existing) files.set(`${outputDir}/keep`, 'original');
  const events: string[] = [];
  const total = options.total ?? 3;
  const fs: MessagesFsServiceShape = {
    rm: () => {
      throw new Error('Complete output must never remove files');
    },
    mkdir: (path) =>
      path === outputDir && options.existing
        ? Effect.fail(Object.assign(new Error('exists'), { code: 'EEXIST' }))
        : Effect.succeed(undefined),
    writeFile: (path, data) =>
      Effect.gen(function* () {
        if (
          (options.fsFailure === 'message' && path.endsWith('.md')) ||
          options.fsFailure === 'prefix'
        ) {
          return yield* Effect.fail(new Error('write failed'));
        }
        files.set(path, data);
        events.push('write');
      }),
    appendFile: (path, data) =>
      Effect.gen(function* () {
        if (options.fsFailure === 'append') return yield* Effect.fail(new Error('append failed'));
        files.set(path, (files.get(path) ?? '') + data);
      }),
    rename: (oldPath, newPath) =>
      Effect.gen(function* () {
        if (options.fsFailure === 'rename') return yield* Effect.fail(new Error('rename failed'));
        files.set(newPath, files.get(oldPath)!);
        files.delete(oldPath);
      }),
  };
  let sessionReads = 0;
  const query = vi.fn(async (endpoint, args) => {
    const name = getFunctionName(endpoint);
    if (name === 'conversation:listSessions') {
      sessionReads += 1;
      return {
        sessions: [
          {
            sessionId: markerId,
            startedAt: 1000,
            endExclusive: options.changed && sessionReads > 1 ? 9999 : null,
            contentPreview: 'start',
          },
        ],
        selectedSessionId: markerId,
        prevSessionId: null,
        nextSessionId: null,
        hasTimelineMessages: true,
      };
    }
    if (name !== 'conversation:listSessionMessages') throw new Error('Count queries are forbidden');
    events.push('query');
    const cursor = args.paginationOpts.cursor;
    if (options.queryFailure && cursor) throw new Error('query failed');
    if (options.emptyPage && cursor === null)
      return { page: [], isDone: false, continueCursor: 'empty' };
    const start = cursor && cursor !== 'empty' ? Number(cursor) : 0;
    const end = Math.min(start + 50, total);
    const page = Array.from({ length: end - start }, (_, offset) => message(start + offset));
    if (options.backward && start > 0) page[0] = message(0);
    if (options.nextMarker)
      page.push(message(999, { _id: 'next', senderRole: 'user', startInNewSession: true }));
    // Filtering is also checked defensively at the local boundary.
    page.push(message(end, { _id: `progress-${end}`, type: 'progress' }));
    return {
      page,
      isDone: options.stall !== undefined ? false : end >= total,
      continueCursor: options.stall ?? String(end),
    };
  });
  const layer = Layer.mergeAll(
    commandServicesLayerFromDeps({
      backend: { query, mutation: async () => ({}) },
      session: {
        getSessionId: async () => 'auth' as never,
        getConvexUrl: () => 'http://test',
        getOtherSessionUrls: async () => [],
      },
    }),
    Layer.succeed(MessagesFsService, fs)
  );
  return {
    files,
    events,
    query,
    run: () =>
      Effect.runPromiseExit(
        downloadCompleteMessagesEffect('jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2', {
          role: 'prime',
          sessionId: markerId,
          outputDir,
        }).pipe(Effect.provide(layer))
      ),
  };
}

afterEach(() => vi.restoreAllMocks());

test('streams 5,101 messages and actual manifest counts without a count query', async () => {
  const h = harness({ total: 5101, emptyPage: true });
  expect((await h.run())._tag).toBe('Success');
  const manifest = JSON.parse(h.files.get(`${outputDir}/manifest.json`)!);
  expect(manifest).toMatchObject({
    count: 5101,
    complete: true,
    truncated: false,
    session: { messageCount: 5101 },
  });
  expect(manifest.messages).toHaveLength(5101);
  expect(new Set(manifest.messages.map((entry: { id: string }) => entry.id)).size).toBe(5101);
  expect(h.files.size).toBe(5102);
  expect(h.files.has(`${outputDir}/manifest.json.partial`)).toBe(false);
  const secondNonemptyQuery = h.events.indexOf('query', h.events.indexOf('query', 2) + 1);
  expect(
    h.events.slice(0, secondNonemptyQuery).filter((event) => event === 'write').length
  ).toBeGreaterThan(1);
  for (const [endpoint, args] of h.query.mock.calls) {
    if (getFunctionName(endpoint) === 'conversation:listSessionMessages') {
      expect(args).toMatchObject({
        sessionMarkerId: markerId,
        endExclusive: null,
        includeDocumentBodies: true,
        paginationOpts: { numItems: 50 },
      });
    }
  }
});

test('stops before a later marker', async () => {
  const h = harness({ nextMarker: true });
  expect((await h.run())._tag).toBe('Success');
  const manifest = JSON.parse(h.files.get(`${outputDir}/manifest.json`)!);
  expect(manifest.messages.map((entry: { id: string }) => entry.id)).toEqual([
    'marker',
    'message-1',
    'message-2',
  ]);
});

test.each([
  { stall: '' },
  { stall: '50', total: 120 },
  { backward: true, total: 120 },
  { changed: true },
  { queryFailure: true, total: 120 },
  { fsFailure: 'message' as const },
  { fsFailure: 'append' as const },
  { fsFailure: 'rename' as const },
  { fsFailure: 'prefix' as const },
])('leaves incomplete output without success: %j', async (options) => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const h = harness(options);
  const exit = await h.run();
  expect(exit._tag).toBe('Failure');
  expect(h.files.has(`${outputDir}/manifest.json`)).toBe(false);
  expect(error).toHaveBeenCalledWith(expect.stringContaining(`Incomplete download: ${outputDir}`));
  expect(log).not.toHaveBeenCalled();
  if (exit._tag === 'Failure' && options.changed) {
    expect(Cause.findErrorOption(exit.cause)).toMatchObject({ value: { _tag: 'SessionChanged' } });
  }
});

test('rejects existing output without changing contents', async () => {
  const h = harness({ existing: true });
  expect((await h.run())._tag).toBe('Failure');
  expect([...h.files]).toEqual([[`${outputDir}/keep`, 'original']]);
  expect(h.events).toEqual([]);
});
