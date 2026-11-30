/**
 * document publish / revise — Unit Tests
 *
 * Drives the exported entry points with injected backend/session deps so the
 * Effect pipeline, the local pre-checks and the error mapping run for real; only
 * the Convex ports, the stdin process boundary and the console/exit sinks are
 * substituted.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConvexError } from 'convex/values';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { publishDocument, reviseDocument } from './write.js';
import type { ConvexCommandDeps } from '../../infrastructure/deps/create-convex-command-deps.js';

vi.mock('../../utils/stdin.js', () => ({
  readStdin: vi.fn(async () => '# Piped note\n\nFrom stdin.'),
}));

const TEST_CHATROOM_ID = 'test_chatroom_id_12345678';
const TEST_SESSION_ID = 'test-session-id';

function createMockDeps(overrides?: Partial<ConvexCommandDeps>): ConvexCommandDeps {
  return {
    backend: {
      mutation: vi.fn().mockResolvedValue({
        documentId: 'doc_1',
        groupId: 'grp_1',
        version: 1,
      }),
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

let workDir: string;
let exitSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'document-write-unit-'));
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function markdownFile(name: string, body: string): string {
  const path = join(workDir, name);
  writeFileSync(path, body, 'utf-8');
  return path;
}

function stdout(): string {
  return logSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call: unknown[]) => call.join(' ')).join('\n');
}

describe('publishDocument', () => {
  test('publishes a note as coordinator and cites the new version', async () => {
    const deps = createMockDeps();
    const fromFile = markdownFile('note.md', '# Note\n\nHandoff context.');

    await publishDocument(TEST_CHATROOM_ID, { role: 'coordinator', kind: 'note', fromFile }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(deps.backend.mutation).toHaveBeenCalledWith(expect.anything(), {
      sessionId: TEST_SESSION_ID,
      chatroomId: TEST_CHATROOM_ID,
      senderRole: 'coordinator',
      kind: 'note',
      content: '# Note\n\nHandoff context.',
    });
    const output = stdout();
    expect(output).toContain('✅ Document published');
    expect(output).toContain('Document ID: doc_1');
    expect(output).toContain('Cite as: doc_1@1');
  });

  test('defaults --kind to the kind the role owns', async () => {
    const deps = createMockDeps();
    const fromFile = markdownFile('prd.md', '# PRD: Feature\n');

    await publishDocument(TEST_CHATROOM_ID, { role: 'product-manager', fromFile }, deps);

    expect(deps.backend.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ senderRole: 'product-manager', kind: 'prd' })
    );
  });

  test('refuses a role outside the kind author matrix before any backend call', async () => {
    const deps = createMockDeps();
    const fromFile = markdownFile('design.md', '# Design\n');

    await publishDocument(
      TEST_CHATROOM_ID,
      { role: 'product-manager', kind: 'design', fromFile },
      deps
    );

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('INVALID_DOCUMENT_AUTHOR');
    expect(stderr()).toContain('Allowed roles: architect, prompt-engineer');
    expect(stdout()).not.toContain('Cite as:');
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  test.each(['plan', 'nope'])(
    'refuses the unpublishable kind "%s" before any backend call',
    async (kind) => {
      const deps = createMockDeps();
      const fromFile = markdownFile('kind.md', '# Kind\n');

      await publishDocument(TEST_CHATROOM_ID, { role: 'architect', kind, fromFile }, deps);

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(stderr()).toContain('INVALID_DOCUMENT_KIND');
      expect(stderr()).toContain(
        'Publishable kinds: prd, design, ux-design, research, review, note'
      );
      expect(deps.backend.mutation).not.toHaveBeenCalled();
    }
  );

  test('refuses a constructor-named kind rather than treating it as publishable', async () => {
    const deps = createMockDeps();
    const fromFile = markdownFile('ctor.md', '# Kind\n');

    await publishDocument(
      TEST_CHATROOM_ID,
      { role: 'coordinator', kind: 'constructor', fromFile },
      deps
    );

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('INVALID_DOCUMENT_KIND');
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  test('refuses a non-markdown --from-file before any backend call', async () => {
    const deps = createMockDeps();
    const fromFile = markdownFile('note.txt', 'plain text');

    await publishDocument(TEST_CHATROOM_ID, { role: 'coordinator', fromFile }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('--from-file must be a markdown file');
    expect(deps.backend.mutation).not.toHaveBeenCalled();
  });

  test('publishes the stdin body when --from-file is -', async () => {
    const deps = createMockDeps();

    await publishDocument(TEST_CHATROOM_ID, { role: 'coordinator', fromFile: '-' }, deps);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(deps.backend.mutation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ content: '# Piped note\n\nFrom stdin.' })
    );
  });

  test('prints the backend INVALID_PRD errors with line numbers and no citation', async () => {
    const deps = createMockDeps();
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ConvexError({
        code: 'INVALID_PRD',
        message: 'PRD does not match the PRD template',
        errors: [{ code: 'PRD_SECTION_MISSING', line: 4, message: 'Missing section "Summary".' }],
      })
    );
    const fromFile = markdownFile('bad-prd.md', '# PRD: Broken\n');

    await publishDocument(TEST_CHATROOM_ID, { role: 'product-manager', fromFile }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('line 4: PRD_SECTION_MISSING');
    expect(stdout()).not.toContain('Cite as:');
  });

  test('prints the backend message and the active-task hint on NO_ACTIVE_TASK', async () => {
    const deps = createMockDeps();
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ConvexError({
        code: 'NO_ACTIVE_TASK',
        message: 'Sender "coordinator" has no active task in this chatroom.',
      })
    );
    const fromFile = markdownFile('idle.md', '# Idle\n');

    await publishDocument(TEST_CHATROOM_ID, { role: 'coordinator', fromFile }, deps);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('Sender "coordinator" has no active task in this chatroom.');
    expect(stderr()).toContain('only works while you are working on a task');
  });
});

describe('reviseDocument', () => {
  test('writes the next version and cites the new version id', async () => {
    const deps = createMockDeps();
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockResolvedValue({
      documentId: 'doc_2',
      groupId: 'grp_1',
      version: 2,
    });
    const fromFile = markdownFile('revised.md', '# Revised\n');

    await reviseDocument(
      TEST_CHATROOM_ID,
      { role: 'product-manager', documentId: 'doc_1', fromFile },
      deps
    );

    expect(deps.backend.mutation).toHaveBeenCalledWith(expect.anything(), {
      sessionId: TEST_SESSION_ID,
      chatroomId: TEST_CHATROOM_ID,
      documentId: 'doc_1',
      senderRole: 'product-manager',
      content: '# Revised\n',
    });
    const output = stdout();
    expect(output).toContain('✅ Document revised');
    expect(output).toContain('Cite as: doc_2@2');
    expect(output).toContain('Group ID: grp_1');
  });

  test('prints the backend message when the revised id is superseded', async () => {
    const deps = createMockDeps();
    (deps.backend.mutation as ReturnType<typeof vi.fn>).mockRejectedValue(
      new ConvexError({
        code: 'STALE_DOCUMENT_VERSION',
        message: 'Document doc_1 is no longer the latest version.',
      })
    );
    const fromFile = markdownFile('stale.md', '# Stale\n');

    await reviseDocument(
      TEST_CHATROOM_ID,
      { role: 'product-manager', documentId: 'doc_1', fromFile },
      deps
    );

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('Document doc_1 is no longer the latest version.');
    expect(stdout()).not.toContain('Cite as:');
  });
});
