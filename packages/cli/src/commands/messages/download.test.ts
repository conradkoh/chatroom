import type { Message } from '@workspace/backend/src/domain/entities/message';
import { getFunctionName } from 'convex/server';
import { ConvexError } from 'convex/values';
import { Cause, Effect, Layer } from 'effect';
import type { Exit } from 'effect';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { downloadMessagesEffect, resolveDownloadOutputDir } from './download.js';
import { MessagesFsService } from './messages-fs-service.js';
import { api } from '../../api.js';
import { commandServicesLayerFromDeps } from '../../infrastructure/services/index.js';

const CHATROOM_ID = 'jn7fmvz7sd76z5wwgj1m7ty6vd7z81x2';
const S1 = 'msg_session_one_1234567890';
const S2 = 'msg_session_two_1234567890';
const S3 = 'msg_session_three_123456789';
const S_PREV = 'msg_session_prev_123456789';
const S_NEXT = 'msg_session_next_123456789';
const S_STALE = 'msg_session_stale_123456789';

const LIST_SESSIONS = getFunctionName(api.conversation.listSessions);
const GET_SESSION_MESSAGE_COUNT = getFunctionName(api.conversation.getSessionMessageCount);
const LIST_SESSION_MESSAGES = getFunctionName(api.conversation.listSessionMessages);

interface SessionWindowLike {
  sessions: {
    sessionId: string;
    startedAt: number;
    endExclusive: number | null;
    contentPreview: string;
    messageCount: number;
  }[];
  selectedSessionId: string | null;
  prevSessionId: string | null;
  nextSessionId: string | null;
  hasTimelineMessages: boolean;
}

interface SessionMessagesBatch {
  page: Message[];
  isDone: boolean;
  continueCursor: string;
}

interface BatchQueryArgs {
  sessionMarkerId: string;
  paginationOpts: { cursor: string | null };
  [key: string]: unknown;
}

interface SessionsQueryArgs {
  [key: string]: unknown;
}

function message(id: string, creationTime: number, overrides: Partial<Message> = {}): Message {
  return {
    _id: id,
    _creationTime: creationTime,
    type: 'message',
    senderRole: 'planner',
    targetRole: 'user',
    content: `content ${id}`,
    ...overrides,
  } as Message;
}

function marker(id: string, creationTime: number, overrides: Partial<Message> = {}): Message {
  return message(id, creationTime, {
    senderRole: 'user',
    targetRole: 'planner',
    content: `request ${id}`,
    startInNewSession: true,
    ...overrides,
  });
}

function session(
  sessionId: string,
  startedAt: number,
  endExclusive: number | null,
  messageCount: number
): SessionWindowLike['sessions'][number] {
  return {
    sessionId,
    startedAt,
    endExclusive,
    contentPreview: `request ${sessionId}`,
    messageCount,
  };
}

function windowFor(
  sessions: SessionWindowLike['sessions'],
  selectedSessionId: string | null,
  extras: Partial<SessionWindowLike> = {}
): SessionWindowLike {
  return {
    sessions,
    selectedSessionId,
    prevSessionId: null,
    nextSessionId: null,
    hasTimelineMessages: sessions.length > 0,
    ...extras,
  };
}

function paginate(all: Message[], cursor: string | null): SessionMessagesBatch {
  const start = cursor ? Number(cursor) : 0;
  const batch = all.slice(start, start + 50);
  const next = start + batch.length;
  return { page: batch, isDone: next >= all.length, continueCursor: String(next) };
}

function makeBackend(config: {
  window: SessionWindowLike | Error;
  messagesBySession?: Record<string, Message[]>;
  listSessionMessages?: (args: BatchQueryArgs, callIndex: number) => SessionMessagesBatch;
}) {
  let batchCall = 0;
  const query = vi.fn(async (endpoint: unknown, args: BatchQueryArgs) => {
    const name = getFunctionName(endpoint as never);
    if (name === LIST_SESSIONS) {
      if (config.window instanceof Error) throw config.window;
      return config.window;
    }
    if (name === GET_SESSION_MESSAGE_COUNT) {
      if (config.window instanceof Error) throw config.window;
      const session = config.window.sessions.find(
        (candidate) => candidate.sessionId === args.sessionMarkerId
      );
      return { messageCount: session?.messageCount ?? 0, capped: false };
    }
    if (name === LIST_SESSION_MESSAGES) {
      const callIndex = batchCall++;
      if (config.listSessionMessages) return config.listSessionMessages(args, callIndex);
      return paginate(
        config.messagesBySession?.[args.sessionMarkerId] ?? [],
        args.paginationOpts.cursor
      );
    }
    throw new Error('unexpected endpoint');
  });
  return { query };
}

function createFakeFs() {
  const files = new Map<string, string>();
  const writeOrder: string[] = [];
  const rm = vi.fn(() => Effect.void);
  const mkdir = vi.fn(() => Effect.succeed(undefined));
  return {
    files,
    writeOrder,
    appendFile: () => Effect.void,
    rename: () => Effect.void,
    writeFile: (path: string, data: string) =>
      Effect.sync(() => {
        files.set(path, data);
        writeOrder.push(path);
      }),
    mkdir,
    rm,
  };
}

function extractError<E>(exit: Exit.Exit<unknown, E>): E | null {
  if (exit._tag !== 'Failure') return null;
  const option = Cause.findErrorOption(exit.cause);
  return option._tag === 'Some' ? option.value : null;
}

async function runDownload(
  config: Parameters<typeof makeBackend>[0],
  options: Parameters<typeof downloadMessagesEffect>[1]
) {
  const fs = createFakeFs();
  const backend = makeBackend(config);
  const layer = Layer.mergeAll(
    commandServicesLayerFromDeps({
      backend: {
        query: backend.query,
        mutation: async () => ({}),
      },
      session: {
        getSessionId: async () => 'sess123' as never,
        getConvexUrl: () => 'http://test:3210',
        getOtherSessionUrls: async () => [],
      },
    }),
    Layer.succeed(MessagesFsService, fs)
  );

  const exit = await Effect.runPromiseExit(
    downloadMessagesEffect(CHATROOM_ID, options).pipe(Effect.provide(layer))
  );
  return { exit, fs, backend };
}

function readManifest(fs: ReturnType<typeof createFakeFs>) {
  const path = [...fs.files.keys()].find((p) => p.endsWith('manifest.json'));
  expect(path).toBeTruthy();
  return JSON.parse(fs.files.get(path as string) as string);
}

function messageFiles(fs: ReturnType<typeof createFakeFs>) {
  return fs.writeOrder.filter((path) => !path.endsWith('manifest.json'));
}

function sessionsQueryArgs(backend: ReturnType<typeof makeBackend>): SessionsQueryArgs {
  const call = backend.query.mock.calls.find(
    ([endpoint]) => getFunctionName(endpoint as never) === LIST_SESSIONS
  );
  return call?.[1] as SessionsQueryArgs;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveDownloadOutputDir', () => {
  test('resolves an absolute path under the sessions folder', () => {
    const path = resolveDownloadOutputDir('/home/user/project');
    expect(path).toMatch(/^\/home\/user\/project\/\.chatroom\/downloads\/sessions\/[^/]+$/);
    expect(path).not.toMatch(/^\./);
  });
});

describe('downloadMessagesEffect', () => {
  test('downloads the latest session by default', async () => {
    const start = marker(S1, 5_000);
    const timeline = message('msg_latest_timeline', 5_001);
    const { exit, fs, backend } = await runDownload(
      {
        window: windowFor([session(S1, 5_000, null, 2)], S1),
        messagesBySession: { [S1]: [start, timeline] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.messages.map((m: { id: string }) => m.id)).toEqual([S1, 'msg_latest_timeline']);
    const args = sessionsQueryArgs(backend);
    expect(args).toMatchObject({ before: 0, after: 0 });
    expect(args.selectedSessionMarkerId).toBeUndefined();
  });

  test('downloads the named session and passes the marker id and end bound', async () => {
    const start = marker(S2, 2_000);
    const reply = message('msg_two_reply', 2_001);
    const { exit, fs, backend } = await runDownload(
      {
        window: windowFor([session(S2, 2_000, 3_000, 2)], S2, {
          prevSessionId: S1,
          nextSessionId: S3,
        }),
        messagesBySession: { [S2]: [start, reply] },
      },
      { role: 'builder', sessionId: S2 }
    );

    expect(exit._tag).toBe('Success');
    expect(sessionsQueryArgs(backend)).toMatchObject({ selectedSessionMarkerId: S2 });
    const batchCall = backend.query.mock.calls.find(
      ([endpoint]) => getFunctionName(endpoint as never) === LIST_SESSION_MESSAGES
    );
    expect(batchCall?.[1]).toMatchObject({
      sessionMarkerId: S2,
      endExclusive: 3_000,
      includeDocumentBodies: true,
    });
    const manifest = readManifest(fs);
    expect(manifest.selection).toEqual({ sessionId: S2 });
    expect(manifest.session).toEqual({
      sessionId: S2,
      startedAt: new Date(2_000).toISOString(),
      endExclusive: new Date(3_000).toISOString(),
      messageCount: 2,
    });
    expect(manifest.prevSessionId).toBe(S1);
    expect(manifest.nextSessionId).toBe(S3);
  });

  test('pages through 120 messages in 50-row batches without duplicates', async () => {
    const all = [
      marker(S1, 1_000),
      ...Array.from({ length: 119 }, (_, i) => message(`msg_timeline_${i}`, 1_001 + i)),
    ];
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 120)], S1),
        messagesBySession: { [S1]: all },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    const ids = manifest.messages.map((m: { id: string }) => m.id);
    expect(ids).toEqual(all.map((m) => m._id));
    expect(new Set(ids).size).toBe(120);
    expect(messageFiles(fs)).toHaveLength(120);
  });

  test('writes the documented session manifest shape with no page keys', async () => {
    const start = marker(S1, 1_000);
    const handoff = message('msg_handoff', 1_001, {
      type: 'handoff',
      senderRole: 'planner',
      targetRole: 'user',
      senderAgent: { harness: 'claude-sdk', model: 'anthropic/claude-sonnet-4' },
    });
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 2)], S1, { prevSessionId: S_PREV }),
        messagesBySession: { [S1]: [start, handoff] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(Object.keys(manifest).sort()).toEqual(
      [
        'chatroomId',
        'downloadedAt',
        'format',
        'selection',
        'session',
        'prevSessionId',
        'nextSessionId',
        'count',
        'complete',
        'truncated',
        'oldestDownloadedAt',
        'newestDownloadedAt',
        'messages',
      ].sort()
    );
    expect(Object.keys(manifest.selection)).toEqual(['sessionId']);
    expect(Object.keys(manifest.session).sort()).toEqual(
      ['sessionId', 'startedAt', 'endExclusive', 'messageCount'].sort()
    );
    expect(Object.keys(manifest.messages[1]).sort()).toEqual(
      [
        'id',
        'file',
        'createdAt',
        'senderRole',
        'targetRole',
        'senderAgent',
        'startsNewSession',
      ].sort()
    );
    expect(manifest).not.toHaveProperty('pages');
    expect(manifest).not.toHaveProperty('prevPageId');
    expect(manifest).not.toHaveProperty('nextPageId');
    expect(manifest.messages[1]).not.toHaveProperty('pageId');
    expect(JSON.stringify(manifest)).not.toContain('pageId');
  });

  test('the marker file alone carries the new-session tag', async () => {
    const start = marker(S1, 1_000);
    const timeline = message('msg_marked_timeline', 1_001);
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 2)], S1),
        messagesBySession: { [S1]: [start, timeline] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.messages.map((m: { startsNewSession: boolean }) => m.startsNewSession)).toEqual(
      [true, false]
    );
    const fileFor = (id: string) => {
      const entry = manifest.messages.find((m: { id: string }) => m.id === id);
      return [...fs.files.entries()].find(([path]) => path.endsWith(entry.file))?.[1] as string;
    };
    expect(fileFor(S1).split('\n')[0]).toBe(
      '1970-01-01T00:00:01.000Z | user → planner | new-session'
    );
    expect(fileFor('msg_marked_timeline').split('\n')[0]).toBe(
      '1970-01-01T00:00:01.001Z | planner → user'
    );
  });

  test('tags from the message marker, not from the session ref', async () => {
    const start = message(S1, 1_000, { senderRole: 'user', targetRole: 'planner' });
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 1)], S1),
        messagesBySession: { [S1]: [start] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.messages[0].startsNewSession).toBe(false);
    const file = [...fs.files.entries()].find(([path]) => path.endsWith(manifest.messages[0].file));
    expect((file?.[1] as string).split('\n')[0]).not.toContain('new-session');
  });

  test('open-session guard excludes a later marker', async () => {
    const start = marker(S1, 1_000);
    const timeline = message('msg_timeline', 1_001);
    const newerMarker = marker(S_NEXT, 1_002);
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 2)], S1),
        messagesBySession: { [S1]: [start, timeline, newerMarker] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.messages.map((m: { id: string }) => m.id)).toEqual([S1, 'msg_timeline']);
    expect(manifest.complete).toBe(true);
  });

  test('truncates at --max-messages and prints the retry command', async () => {
    const all = [marker(S1, 1_000), message('msg_t1', 1_001), message('msg_t2', 1_002)];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 3)], S1),
        messagesBySession: { [S1]: all },
      },
      { role: 'builder', maxMessages: '2' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.count).toBe(2);
    expect(manifest.complete).toBe(false);
    expect(manifest.truncated).toBe(true);
    expect(manifest.session.messageCount).toBe(3);
    const output = log.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(output).toContain('complete=false truncated=true messageCount=3');
    expect(output).toContain(`--session-id=${S1} --max-messages=4`);
  });

  test('at the absolute cap prints the limit line instead of a repeated command', async () => {
    const total = 5_001;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, total)], S1),
        listSessionMessages: (args) => {
          const start = args.paginationOpts.cursor ? Number(args.paginationOpts.cursor) : 0;
          const page_: Message[] = [];
          for (let index = start; index < Math.min(start + 50, total); index += 1) {
            page_.push(
              index === 0 ? marker(S1, 1_000) : message(`msg_cap_${index}`, 1_000 + index)
            );
          }
          const next = start + page_.length;
          return { page: page_, isDone: next >= total, continueCursor: String(next) };
        },
      },
      { role: 'builder', maxMessages: '5000' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.count).toBe(5_000);
    expect(manifest.truncated).toBe(true);
    const output = log.mock.calls.map((call) => call.join(' ')).join('\n');
    expect(output).toContain('the 5000-message limit was reached');
    expect(output).not.toContain('--max-messages=5000');
  });

  test('does not report truncation when the cap lands exactly at the end', async () => {
    const all = [marker(S1, 1_000), message('msg_t1', 1_001)];
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 2)], S1),
        messagesBySession: { [S1]: all },
      },
      { role: 'builder', maxMessages: '2' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    expect(manifest.count).toBe(2);
    expect(manifest.complete).toBe(true);
    expect(manifest.truncated).toBe(false);
  });

  test('prints the empty-state line and writes nothing for an empty chatroom', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { exit, fs } = await runDownload(
      { window: windowFor([], null, { hasTimelineMessages: false }) },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    expect(log.mock.calls[0]?.[0]).toBe(
      '📭 No conversation sessions: this chatroom has no messages yet.'
    );
    expect(fs.writeOrder).toHaveLength(0);
    expect(fs.rm).not.toHaveBeenCalled();
  });

  test('fails with NoNewSessionMarker when the room has messages but no marker', async () => {
    const { exit, fs } = await runDownload(
      { window: windowFor([], null, { hasTimelineMessages: true }) },
      { role: 'builder' }
    );

    expect(extractError(exit)).toEqual({ _tag: 'NoNewSessionMarker' });
    expect(fs.writeOrder).toHaveLength(0);
    expect(fs.rm).not.toHaveBeenCalled();
  });

  test('maps SESSION_NOT_FOUND and NOT_A_SESSION_START and writes no files', async () => {
    const notFound = await runDownload(
      {
        window: new ConvexError({ code: 'SESSION_NOT_FOUND', message: 'not found' }),
      },
      { role: 'builder', sessionId: S_STALE }
    );
    expect(extractError(notFound.exit)).toEqual({ _tag: 'SessionNotFound', sessionId: S_STALE });
    expect(notFound.fs.writeOrder).toHaveLength(0);
    expect(notFound.fs.rm).not.toHaveBeenCalled();

    const notStart = await runDownload(
      {
        window: new ConvexError({ code: 'NOT_A_SESSION_START', message: 'not a marker' }),
      },
      { role: 'builder', sessionId: S1 }
    );
    expect(extractError(notStart.exit)).toEqual({ _tag: 'NotASessionStart', sessionId: S1 });
    expect(notStart.fs.writeOrder).toHaveLength(0);
    expect(notStart.fs.rm).not.toHaveBeenCalled();
  });

  test('maps a backend without the session query to BackendWithoutSessions', async () => {
    const { exit, fs } = await runDownload(
      {
        window: new Error("Could not find public function for 'conversation:listSessions'"),
      },
      { role: 'builder' }
    );

    expect(extractError(exit)).toEqual({ _tag: 'BackendWithoutSessions' });
    expect(fs.writeOrder).toHaveLength(0);
    expect(fs.rm).not.toHaveBeenCalled();
  });

  test('retains the senderAgent snapshot in the manifest and linear header', async () => {
    const legacyRow = marker(S1, 1_000);
    const handoffRow = message('msg_handoff_snapshot_456', 2_000, {
      type: 'handoff',
      senderRole: 'planner',
      targetRole: 'user',
      senderAgent: { harness: 'claude-sdk', model: 'anthropic/claude-sonnet-4' },
    });
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 2)], S1),
        messagesBySession: { [S1]: [legacyRow, handoffRow] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    const entryFor = (id: string) => manifest.messages.find((m: { id: string }) => m.id === id);
    const fileFor = (id: string) =>
      [...fs.files.entries()].find(([p]) => p.endsWith(entryFor(id).file))?.[1] as string;

    expect(fileFor(handoffRow._id).split('\n')[0]).toBe(
      '1970-01-01T00:00:02.000Z | planner → user | harness=claude-sdk model=anthropic/claude-sonnet-4'
    );
    expect(entryFor(handoffRow._id).senderAgent).toStrictEqual(handoffRow.senderAgent);
    expect(entryFor(legacyRow._id)).not.toHaveProperty('senderAgent');
  });

  test('writes a document row with its pinned body block', async () => {
    const start = marker(S1, 1_000);
    const documentRow = message('msg_document_body_123', 2_000, {
      type: 'document',
      senderRole: 'architect',
      targetRole: undefined,
      content: '**Release notes** (design, version 2)\n\nCite as: doc_artifact_123@2',
      documentId: 'doc_artifact_123',
      documentGroupId: 'group-release',
      documentVersion: 2,
      documentKind: 'design',
      documentLabel: 'Release notes',
      documentBody: {
        status: 'rendered',
        version: 2,
        currentVersion: 3,
        text: '# Release notes\n\nBody text.',
        truncated: false,
      },
    });
    const { exit, fs } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 2)], S1),
        messagesBySession: { [S1]: [start, documentRow] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const manifest = readManifest(fs);
    const entry = manifest.messages.find((m: { id: string }) => m.id === documentRow._id);
    const file = [...fs.files.entries()].find(([path]) => path.endsWith(entry.file))?.[1] as string;

    expect(file.split('\n')[0]).toBe('1970-01-01T00:00:02.000Z | architect | type=document');
    expect(file).toContain(`${documentRow.content}\n\n[document doc_artifact_123@2]`);
    expect(file).toContain('Kind: design');
    expect(file).toContain('Label: Release notes');
    expect(file).toContain('Author: architect');
    expect(file).toContain('Version: 2 (current version: 3)');
    expect(file).toContain(
      `Read: chatroom document read --chatroom-id="${CHATROOM_ID}" --role="builder" --document-id "doc_artifact_123"`
    );
    expect(file).toContain('# Release notes');
    expect(file).toContain('[/document]');
  });

  test('asks the backend for document bodies on every session fetch', async () => {
    const start = marker(S1, 1_000);
    const { exit, backend } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 1)], S1),
        messagesBySession: { [S1]: [start] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const batchCalls = backend.query.mock.calls.filter(
      ([endpoint]) => getFunctionName(endpoint as never) === LIST_SESSION_MESSAGES
    );
    expect(batchCalls.length).toBeGreaterThan(0);
    for (const [, args] of batchCalls) {
      expect(args).toMatchObject({ includeDocumentBodies: true });
    }
  });

  test('keeps ascending output by omitting newestFirst and newestCreationTime', async () => {
    const start = marker(S1, 1_000);
    const { exit, backend } = await runDownload(
      {
        window: windowFor([session(S1, 1_000, null, 1)], S1),
        messagesBySession: { [S1]: [start] },
      },
      { role: 'builder' }
    );

    expect(exit._tag).toBe('Success');
    const batchCalls = backend.query.mock.calls.filter(
      ([endpoint]) => getFunctionName(endpoint as never) === LIST_SESSION_MESSAGES
    );
    expect(batchCalls.length).toBeGreaterThan(0);
    for (const [, args] of batchCalls) {
      expect(args).not.toHaveProperty('newestFirst');
      expect(args).not.toHaveProperty('newestCreationTime');
    }
  });
});
