/**
 * document list — Unit Tests
 *
 * Drives `listDocuments` with injected backend/session deps; only the Convex
 * ports and the console/exit sinks are substituted.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { listDocuments } from './list.js';
import type { ConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';

const TEST_CHATROOM_ID = 'test_chatroom_id_12345678';
const TEST_SESSION_ID = 'test-session-id';

function createMockDeps(overrides?: Partial<ConvexCommandDeps>): ConvexCommandDeps {
  return {
    backend: {
      mutation: vi.fn().mockResolvedValue(null),
      query: vi.fn().mockResolvedValue([]),
    },
    session: {
      getSessionId: vi.fn().mockResolvedValue(TEST_SESSION_ID),
      getConvexUrl: vi.fn().mockReturnValue('http://test:3210'),
      getOtherSessionUrls: vi.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function stdout(): string {
  return logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

const TWO_ROWS = [
  {
    id: 'doc_1',
    groupId: 'grp_1',
    kind: 'prd',
    ownerRole: 'product-manager',
    filename: 'prd.md',
    version: 2,
    createdAt: Date.parse('2026-11-30T09:00:00.000Z'),
  },
  {
    id: 'doc_2',
    groupId: 'grp_2',
    kind: 'note',
    ownerRole: 'coordinator',
    filename: 'note.md',
    version: 1,
    createdAt: Date.parse('2026-11-29T08:30:00.000Z'),
  },
];

describe('listDocuments', () => {
  test('prints one row per latest document under a count header', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValue(TWO_ROWS);

    await listDocuments(TEST_CHATROOM_ID, {}, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(deps.backend.query).toHaveBeenCalledWith(expect.anything(), {
      sessionId: TEST_SESSION_ID,
      chatroomId: TEST_CHATROOM_ID,
    });
    expect(stdout().split('\n')).toEqual([
      'Documents (2):',
      '  doc_1  v2  prd  product-manager  2026-11-30T09:00:00.000Z  prd.md',
      '  doc_2  v1  note  coordinator  2026-11-29T08:30:00.000Z  note.md',
    ]);
  });

  test('prints the empty message when no document matches', async () => {
    const deps = createMockDeps();

    await listDocuments(TEST_CHATROOM_ID, {}, deps);

    expect(stdout()).toBe('No documents found.');
  });

  test('forwards --kind and --limit to the backend', async () => {
    const deps = createMockDeps();

    await listDocuments(TEST_CHATROOM_ID, { kind: 'prd', limit: '10' }, deps);

    expect(deps.backend.query).toHaveBeenCalledWith(expect.anything(), {
      sessionId: TEST_SESSION_ID,
      chatroomId: TEST_CHATROOM_ID,
      kind: 'prd',
      limit: 10,
    });
  });

  test('refuses an unpublishable --kind before the query', async () => {
    const deps = createMockDeps();

    await listDocuments(TEST_CHATROOM_ID, { kind: 'plan' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('INVALID_DOCUMENT_KIND');
    expect(deps.backend.query).not.toHaveBeenCalled();
  });

  test('refuses a non-integer --limit before the query', async () => {
    const deps = createMockDeps();

    await listDocuments(TEST_CHATROOM_ID, { limit: 'x' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('--limit must be an integer');
    expect(deps.backend.query).not.toHaveBeenCalled();
  });
});
