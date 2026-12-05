/**
 * document read / read-many — Unit Tests
 *
 * Drives `readOneDocument` / `readManyDocuments` with injected backend/session deps.
 * Only the Convex ports and the console/exit sinks are substituted.
 */

import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { readOneDocument, readManyDocuments } from './read.js';
import type { ConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';

const TEST_CHATROOM_ID = 'test_chatroom_id_12345678';
const TEST_SESSION_ID = 'test-session-id';
const CREATED_AT = Date.parse('2026-11-30T09:00:00.000Z');

function createMockDeps(overrides?: Partial<ConvexCommandDeps>): ConvexCommandDeps {
  return {
    backend: {
      mutation: vi.fn().mockResolvedValue(null),
      query: vi.fn().mockResolvedValue(null),
    },
    session: {
      getSessionId: vi.fn().mockResolvedValue(TEST_SESSION_ID),
      getConvexUrl: vi.fn().mockReturnValue('http://test:3210'),
      getOtherSessionUrls: vi.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

/** A `documents.get` payload for a current, non-stale document version. */
function prdView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'doc_2',
    kind: 'prd',
    ownerRole: 'product-manager',
    version: 2,
    createdAt: CREATED_AT,
    content: '# PRD: Feature\n\nThe body.',
    filename: 'prd.md',
    groupId: 'grp_1',
    latestVersion: 2,
    stale: false,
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

describe('readOneDocument', () => {
  test('prints the header, rule, body and rule in order for a PRD', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValue(prdView());

    await readOneDocument(TEST_CHATROOM_ID, { documentId: 'doc_2' }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    const lines = stdout().split('\n');
    const rule = '─'.repeat(50);
    expect(lines).toEqual([
      'Document ID: doc_2',
      'Kind: prd',
      'Owner: product-manager',
      'Version: 2',
      'Created: 2026-11-30T09:00:00.000Z',
      'Group: grp_1',
      rule,
      '# PRD: Feature',
      '',
      'The body.',
      rule,
    ]);
  });

  test('prints the advisory staleness line and still prints the latest content', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValue(
      prdView({ latestVersion: 2, stale: true })
    );

    await readOneDocument(TEST_CHATROOM_ID, { documentId: 'doc_1', expectVersion: '1' }, deps);

    expect(deps.backend.query).toHaveBeenCalledWith(expect.anything(), {
      sessionId: TEST_SESSION_ID,
      chatroomId: TEST_CHATROOM_ID,
      documentId: 'doc_1',
      expectVersion: 1,
    });
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout()).toContain('⚠ Revised since the package: version 2');
    expect(stdout()).toContain('The body.');
  });

  test('prints supersedes and superseded-by links for a plan', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'msg_plan_1',
      kind: 'plan',
      ownerRole: 'architect',
      version: 1,
      createdAt: CREATED_AT,
      content: '# Plan',
      supersedes: 'msg_plan_0',
      supersededBy: 'msg_plan_2',
      latestVersion: 1,
      stale: false,
    });

    await readOneDocument(TEST_CHATROOM_ID, { documentId: 'msg_plan_1' }, deps);

    expect(stdout()).toContain('Kind: plan');
    expect(stdout()).toContain('Supersedes: msg_plan_0');
    expect(stdout()).toContain('⚠ Superseded by msg_plan_2');
  });

  test('prints no group line for a grounding', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'msg_grounding_1',
      kind: 'grounding',
      ownerRole: 'researcher',
      version: 1,
      createdAt: CREATED_AT,
      content: '# Grounding',
      latestVersion: 1,
      stale: false,
    });

    await readOneDocument(TEST_CHATROOM_ID, { documentId: 'msg_grounding_1' }, deps);

    expect(stdout()).toContain('Kind: grounding');
    expect(stdout()).not.toContain('Group:');
  });

  test('exits 1 with the accepted kinds when the id is not found', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ConvexError({ code: 'DOCUMENT_NOT_FOUND', message: 'Document not found: doc_missing' })
    );

    await readOneDocument(TEST_CHATROOM_ID, { documentId: 'doc_missing' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('doc_missing');
    expect(stderr()).toContain(
      'Accepted kinds: prd, design, ux-design, research, review, note, coding-standards-audit, plan, grounding'
    );
  });

  test('rejects a non-integer --expect-version before any backend call', async () => {
    const deps = createMockDeps();

    await readOneDocument(TEST_CHATROOM_ID, { documentId: 'doc_1', expectVersion: 'abc' }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('--expect-version must be an integer');
    expect(deps.backend.query).not.toHaveBeenCalled();
  });
});

describe('readManyDocuments', () => {
  test('exits 1 with the usage line when no ids are given', async () => {
    const deps = createMockDeps();

    await readManyDocuments(TEST_CHATROOM_ID, { documentIds: [] }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('No document ids provided; pass --document-id <id> at least once.');
    expect(deps.backend.query).not.toHaveBeenCalled();
  });

  test('prints each document in order, separated by the = rule', async () => {
    const deps = createMockDeps();
    (deps.backend.query as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(prdView({ id: 'doc_a', content: 'Body A' }))
      .mockResolvedValueOnce(prdView({ id: 'doc_b', content: 'Body B', kind: 'design' }));

    await readManyDocuments(TEST_CHATROOM_ID, { documentIds: ['doc_a', 'doc_b'] }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    const output = stdout();
    expect(output.indexOf('Document ID: doc_a')).toBeLessThan(output.indexOf('Document ID: doc_b'));
    expect(output).toContain('Body A');
    expect(output).toContain('Body B');
    expect(output).toContain(`\n${'='.repeat(60)}\n`);
  });
});
