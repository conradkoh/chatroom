// @vitest-environment node
/**
 * Document CLI end-to-end
 *
 * Drives the real `document publish` → `revise` → `read` → `list` command code (and the real
 * `plan publish` / `grounding publish` code for the message-backed kinds) against the convex-test
 * backend. Only the BackendService/SessionService ports are substituted, so the effect pipeline,
 * the local pre-checks, the output formatting and the error handling all run for real.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionId } from 'convex-helpers/server/sessions';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { listDocuments } from '../../../../packages/cli/src/commands/document/list.js';
import { readOneDocument } from '../../../../packages/cli/src/commands/document/read.js';
import {
  publishDocument,
  reviseDocument,
} from '../../../../packages/cli/src/commands/document/write.js';
import { publishGrounding } from '../../../../packages/cli/src/commands/grounding/publish.js';
import { publishPlan } from '../../../../packages/cli/src/commands/plan/publish.js';
import type { ConvexCommandDeps } from '../../../../packages/cli/src/infrastructure/deps/create-convex-command-deps.js';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { t } from '../../test.setup';
import { createTestSession } from '../helpers/integration';

const PRD_V1 = [
  '# PRD: Document CLI',
  '',
  '## Summary',
  '',
  '- Ship typed documents for the trio.',
  '',
  '## Problem statement',
  '',
  '- Agents cannot cite a published document.',
  '',
  '## Requirements',
  '',
  '### R1 — Publish a PRD',
  '',
  '- The product-manager publishes a PRD the coordinator can cite.',
  '',
  '## In scope',
  '',
  '- The document command group.',
  '',
  '## Out of scope',
  '',
  '- None observed.',
  '',
  '## Consistency with existing functionality',
  '',
  '- Replaces the artifact command for documents.',
  '',
  '## UI and UX review',
  '',
  '- No UI surface: no uiux-engineer design needed.',
  '',
  '## Product decisions made',
  '',
  '- None observed.',
  '',
  '## Open questions for the user',
  '',
  '- None observed.',
].join('\n');

const PRD_V2 = PRD_V1.replace(
  '- Ship typed documents for the trio.',
  '- Ship typed documents, revised.'
);

const PLAN_MARKDOWN = [
  '# CLI plan',
  '',
  '## Sources',
  '- user-request-1',
  '',
  '## Requirements',
  '- Ship the CLI.',
  '',
  '## Constraints',
  '- None.',
  '',
  '## Phases',
  '- P1 — First',
  '- P2 — Second',
  '',
  '## Phase details',
  '',
  '### P1 — First',
  '',
  '#### Requirements',
  '- P1 requirement.',
  '',
  '#### Constraints',
  '- None.',
  '',
  '#### Acceptance criteria',
  '- P1 acceptance.',
  '',
  '### P2 — Second',
  '',
  '#### Depends on',
  '- P1',
  '',
  '#### Requirements',
  '- P2 requirement.',
  '',
  '#### Constraints',
  '- None.',
  '',
  '#### Acceptance criteria',
  '- P2 acceptance.',
].join('\n');

const GROUNDING_MARKDOWN = [
  '# Grounding: document access',
  '',
  '## Request',
  '- Verify the document access matrix. (source: test)',
  '',
  '## Relevant files',
  '- `services/backend/convex/auth/chatroomAccess.ts` — the access matrix, as observed.',
  '',
  '## Entry points',
  '- `requireChatroomAccess` — the single access chokepoint, as observed.',
  '',
  '## Flow',
  '```mermaid',
  'sequenceDiagram',
  '  Agent->>chatrooms: call',
  '```',
  '',
  '## Prior records',
  '- None observed.',
  '',
  '## Not inspected',
  '- None observed.',
].join('\n');

/** Seed the user-origin message + in-progress task a role's agent write requires. */
async function seedActiveTask(chatroomId: Id<'chatroom_rooms'>, role: string): Promise<void> {
  await t.run(async (ctx) => {
    const userMessageId = await ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: 'user',
      content: `Work for ${role}`,
      targetRole: role,
      type: 'message',
      acknowledgedAt: Date.now(),
    });
    const now = Date.now();
    await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: `Work for ${role}`,
      status: 'in_progress',
      assignedTo: role,
      sourceMessageId: userMessageId,
      createdAt: now,
      updatedAt: now,
      queuePosition: 1,
    });
  });
}

/**
 * Deps with `backend.mutation` observed. The spy sees every mutation that reaches the backend, so
 * a local refusal can be asserted as "never called".
 */
function makeDeps(sessionId: SessionId) {
  const mutationSpy = vi.fn();
  const deps: ConvexCommandDeps = {
    backend: {
      mutation: (endpoint, args) => {
        mutationSpy(endpoint, args);
        return t.mutation(endpoint, args);
      },
      query: (endpoint, args) => t.query(endpoint, args),
    },
    session: {
      getSessionId: async () => sessionId,
      getConvexUrl: () => 'https://test.convex.cloud',
      getOtherSessionUrls: async () => [],
    },
  };
  return { deps, mutationSpy };
}

/** A trio room (coordinator, specifier, builder + the optional document roles). */
async function setup(suffix: string) {
  const { sessionId } = await createTestSession(`document-cli-${suffix}`);
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId,
    teamStructureId: 'trio@1',
  });
  return { sessionId, chatroomId, ...makeDeps(sessionId) };
}

/** The value printed after `label: ` in the most recent output, e.g. `Document ID: doc_1`. */
function printed(output: string, label: string): string {
  const match = new RegExp(`${label}: (\\S+)`).exec(output);
  if (!match) throw new Error(`"${label}:" not printed in: ${output}`);
  return match[1]!;
}

let workDir: string;
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let exitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'document-cli-'));
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(workDir, { recursive: true, force: true });
});

function writeBody(name: string, body: string): string {
  const path = join(workDir, name);
  writeFileSync(path, body, 'utf-8');
  return path;
}

function stdout(): string {
  return logSpy.mock.calls.map((call) => (call as unknown[]).join(' ')).join('\n');
}

function stderr(): string {
  return errorSpy.mock.calls.map((call) => (call as unknown[]).join(' ')).join('\n');
}

/** Clear the captured output so the next assertion reads only the next command's output. */
function resetOutput(): void {
  logSpy.mockClear();
  errorSpy.mockClear();
  exitSpy.mockClear();
}

describe('document CLI end-to-end', () => {
  test('publishes a PRD, revises it, reads the stale id and lists the latest version', async () => {
    const { chatroomId, deps } = await setup('prd-loop');
    await seedActiveTask(chatroomId, 'product-manager');

    await publishDocument(
      chatroomId,
      { role: 'product-manager', fromFile: writeBody('prd-v1.md', PRD_V1) },
      deps
    );
    expect(exitSpy).not.toHaveBeenCalled();
    const published = stdout();
    const documentId = printed(published, 'Document ID');
    const groupId = printed(published, 'Group ID');
    expect(published).toContain('Kind: prd');
    expect(published).toContain('Version: 1');
    expect(published).toContain(`Cite as: ${documentId}@1`);

    resetOutput();
    await readOneDocument(chatroomId, { documentId }, deps);
    expect(stdout()).toContain('Kind: prd');
    expect(stdout()).toContain('Owner: product-manager');
    expect(stdout()).toContain('Version: 1');
    expect(stdout()).toContain('## Requirements');

    resetOutput();
    await reviseDocument(
      chatroomId,
      { role: 'product-manager', documentId, fromFile: writeBody('prd-v2.md', PRD_V2) },
      deps
    );
    expect(exitSpy).not.toHaveBeenCalled();
    const revised = stdout();
    const revisedId = printed(revised, 'Document ID');
    expect(stdout()).toContain('✅ Document revised');
    expect(revised).toContain('Version: 2');
    expect(revised).toContain(`Cite as: ${revisedId}@2`);
    expect(revised).toContain(`Group ID: ${groupId}`);

    // The package cited the first id; reading it resolves to the latest version and warns.
    resetOutput();
    await readOneDocument(chatroomId, { documentId, expectVersion: '1' }, deps);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout()).toContain('Version: 2');
    expect(stdout()).toContain('⚠ Revised since the package: version 2');
    expect(stdout()).toContain('Ship typed documents, revised.');

    resetOutput();
    await listDocuments(chatroomId, {}, deps);
    expect(stdout()).toContain('Documents (1):');
    expect(stdout()).toContain(revisedId);
  });

  test('reads a plan and a grounding through the same façade as a document', async () => {
    const { chatroomId, deps } = await setup('plan-grounding');
    await seedActiveTask(chatroomId, 'architect');
    await seedActiveTask(chatroomId, 'researcher');

    await publishPlan(chatroomId, { role: 'architect', content: PLAN_MARKDOWN }, deps);
    const planId = printed(stdout(), 'Plan ID');
    resetOutput();
    await readOneDocument(chatroomId, { documentId: planId }, deps);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout()).toContain('Kind: plan');
    expect(stdout()).toContain('# CLI plan');

    resetOutput();
    await publishGrounding(
      chatroomId,
      { role: 'researcher', content: GROUNDING_MARKDOWN, cliInvocation: 'chatroom' },
      deps
    );
    const groundingId = printed(stdout(), 'Grounding ID');
    resetOutput();
    await readOneDocument(chatroomId, { documentId: groundingId }, deps);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(stdout()).toContain('Kind: grounding');
    expect(stdout()).not.toContain('Group:');
  });

  test('refuses a design published by a product-manager before any backend write', async () => {
    const { chatroomId, deps, mutationSpy } = await setup('design-refused');
    await seedActiveTask(chatroomId, 'product-manager');

    await publishDocument(
      chatroomId,
      {
        role: 'product-manager',
        kind: 'design',
        fromFile: writeBody('design.md', '# Design\n'),
      },
      deps
    );

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderr()).toContain('INVALID_DOCUMENT_AUTHOR');
    expect(stderr()).toContain('Allowed roles: architect, prompt-engineer');
    expect(stdout()).not.toContain('Cite as:');
    expect(mutationSpy).not.toHaveBeenCalled();
    const rows = await t.run((ctx) =>
      ctx.db
        .query('chatroom_artifacts')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect()
    );
    expect(rows).toHaveLength(0);
  });

  test('the published document leaves one timeline row whose citation matches the CLI output', async () => {
    const { chatroomId, deps } = await setup('row-on-publish');
    await seedActiveTask(chatroomId, 'product-manager');

    await publishDocument(
      chatroomId,
      { role: 'product-manager', fromFile: writeBody('prd-v1.md', PRD_V1) },
      deps
    );
    const documentId = printed(stdout(), 'Document ID');

    const rows = await t.run(async (ctx) => {
      const all = await ctx.db
        .query('chatroom_messages')
        .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
        .collect();
      return all.filter((row) => row.type === 'document');
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]!.documentId).toBe(documentId);
    expect(rows[0]!.documentVersion).toBe(1);
    expect(rows[0]!.documentKind).toBe('prd');
    expect(rows[0]!.content).toContain(`Cite as: ${documentId}@1`);
    expect(rows[0]!.content).not.toContain('## Requirements');

    expect(rows[0]!.documentLabel).toBe('PRD: Document CLI');
    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', rows[0]!.documentId));
    expect(stored?.description).toBe('PRD: Document CLI');
    expect(stored?.filename).toBe('prd.md');

    // `chatroom document list` never printed `description`, so its output is unchanged by the label.
    resetOutput();
    await listDocuments(chatroomId, {}, deps);
    expect(stdout()).toContain('Documents (1):');
    expect(stdout()).toContain(`${documentId}  v1  prd  product-manager`);
    expect(stdout()).toContain('prd.md');
    expect(stdout()).not.toContain('PRD: Document CLI');
  });
});
