/**
 * documents — integration tests
 *
 * Real convex-test backend, public functions only: `documents.publish`,
 * `documents.revise`, `documents.get` and `documents.list`, plus the artifact,
 * plan and grounding ids they resolve. Each publish and revise also writes a
 * `type: 'document'` timeline row in the same mutation. The fixture is a duo
 * chatroom with an in-progress task per publishing role, seeded through `t.run`
 * the same way `tests/integration/plan.spec.ts` seeds its tasks.
 */

import { readFileSync } from 'node:fs';

import type { SessionId } from 'convex-helpers/server/sessions';
import { describe, expect, test } from 'vitest';

import type { DocumentKind } from '../src/domain/entities/document';
import { syncDocumentHeader } from '../src/domain/usecase/document/document-header';
import { t } from '../test.setup';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createPlannerBuilderDuoChatroom, createTestSession } from '../tests/helpers/integration';

/** The golden PRD: the same document the product-manager prompt is specified to emit. */
const VALID_PRD = readFileSync(
  new URL('../src/domain/prd/__fixtures__/prd-v1.md', import.meta.url),
  'utf8'
);

/** A PRD missing "## In scope", for the template-refusal case. */
const PRD_MISSING_IN_SCOPE = VALID_PRD.replace(
  '## In scope\n\n- The backend document contract and its read façade.\n\n',
  ''
);

const FREE_FORM =
  '# Design: document contract\n\nAny markdown body is valid for a non-prd document.\n';

/** Appended to a published body so "no body in the row's content" is assertable. */
const BODY_MARKER = 'Section: the body never reaches the row';

/** A valid plan, published by the architect for the plan-id read. */
const PLAN_MARKDOWN = readFileSync(
  new URL('../src/domain/plan/__fixtures__/plan-v1.md', import.meta.url),
  'utf8'
);

const GROUNDING_MARKDOWN = [
  '# Grounding: Add grounding messages',
  '',
  '## Request',
  '- Add grounding messages to the handoff flow. (source: jd753kwhvfehdf89ta93zyntnh8jxa39)',
  '',
  '## Relevant files',
  '- `services/backend/convex/plans.ts` — plan publish and read functions, as observed.',
  '',
  '## Entry points',
  '- `publish` in `services/backend/convex/plans.ts` — mutation called by the CLI, as observed.',
  '',
  '## Flow',
  '```mermaid',
  'sequenceDiagram',
  '  CLI->>plans: publish',
  '```',
  '',
  '## Prior records',
  '- None observed.',
  '',
  '## Not inspected',
  '- None observed.',
].join('\n');

/** Every publishing role the duo team resolves, so one room can publish every kind. */
const PUBLISHING_ROLES = [
  'product-manager',
  'architect',
  'prompt-engineer',
  'uiux-engineer',
  'researcher',
  'triage',
  'reviewer',
  'planner',
] as const;

/** Seed an in-progress task assigned to `role` so agent writes pass the active-task guard. */
async function seedActiveTask(chatroomId: Id<'chatroom_rooms'>, role: string): Promise<void> {
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert('chatroom_tasks', {
      chatroomId,
      createdBy: 'user',
      content: `Work for ${role}`,
      status: 'in_progress',
      assignedTo: role,
      createdAt: now,
      updatedAt: now,
      queuePosition: 1,
    });
  });
}

/** Seed a user-origin message, which the message-typed read case needs. */
async function seedUserMessage(chatroomId: Id<'chatroom_rooms'>): Promise<Id<'chatroom_messages'>> {
  return await t.run((ctx) =>
    ctx.db.insert('chatroom_messages', {
      chatroomId,
      senderRole: 'user',
      content: 'a plain message',
      type: 'message',
    })
  );
}

async function setup(
  suffix: string,
  roles: readonly string[]
): Promise<{ sessionId: SessionId; chatroomId: Id<'chatroom_rooms'> }> {
  const { sessionId } = await createTestSession(`documents-${suffix}`);
  const chatroomId = await createPlannerBuilderDuoChatroom(sessionId);
  for (const role of roles) await seedActiveTask(chatroomId, role);
  return { sessionId, chatroomId };
}

/** Direct artifact writes bypass publish/revise; re-sync headers as the backfill would. */
async function resyncDocumentHeaders(chatroomId: Id<'chatroom_rooms'>): Promise<void> {
  await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_artifacts')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect();
    for (const row of rows) await syncDocumentHeader(ctx, row);
  });
}

async function countArtifacts(chatroomId: Id<'chatroom_rooms'>): Promise<number> {
  return await t.run(
    async (ctx) =>
      (
        await ctx.db
          .query('chatroom_artifacts')
          .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
          .collect()
      ).length
  );
}

/** Every `type: 'document'` row in the room, oldest first. */
async function documentRows(chatroomId: Id<'chatroom_rooms'>) {
  return await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_messages')
      .withIndex('by_chatroom', (q) => q.eq('chatroomId', chatroomId))
      .collect();
    return rows.filter((row) => row.type === 'document');
  });
}

async function groupLatestRows(groupId: string): Promise<Id<'chatroom_artifacts'>[]> {
  return await t.run(async (ctx) => {
    const rows = await ctx.db
      .query('chatroom_artifacts')
      .withIndex('by_group_latest', (q) => q.eq('artifactGroupId', groupId).eq('isLatest', true))
      .collect();
    return rows.map((row) => row._id);
  });
}

/**
 * A PRD parse error as the backend reports it in `errors`. The code is passed positionally so
 * the backend ConvexError registry scan never reads it as a backend error code.
 */
function prdError(code: string, line: number, message: string): Record<string, unknown> {
  return { code, line, message };
}

/** The error data a rejected Convex call carries, so a test can assert on `errors`. */
async function thrownData(
  call: Promise<unknown>
): Promise<{ code?: string; message?: string; errors?: unknown[] }> {
  try {
    await call;
  } catch (error) {
    return (error as { data: { code?: string; message?: string; errors?: unknown[] } }).data;
  }
  throw new Error('expected the call to be rejected');
}

describe('documents.publish', () => {
  test('publishes each kind by every role the matrix allows', async () => {
    const { sessionId, chatroomId } = await setup('each-kind', PUBLISHING_ROLES);
    const cases: readonly (readonly [DocumentKind, string, string])[] = [
      ['prd', 'product-manager', VALID_PRD],
      ['design', 'architect', FREE_FORM],
      ['design', 'prompt-engineer', FREE_FORM],
      ['ux-design', 'uiux-engineer', FREE_FORM],
      ['research', 'researcher', FREE_FORM],
      ['research', 'triage', FREE_FORM],
      ['review', 'reviewer', FREE_FORM],
      ['coding-standards-audit', 'reviewer', FREE_FORM],
      ['note', 'planner', FREE_FORM],
    ];

    for (const [kind, role, content] of cases) {
      const published = await t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: role,
        kind,
        content,
      });
      expect(published).toMatchObject({ kind, version: 1 });

      const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', published.documentId));
      expect(stored).toMatchObject({
        kind,
        authorRole: role,
        filename: `${kind}.md`,
        artifactGroupId: published.groupId,
        isLatest: true,
        createdBy: sessionId,
        mimeType: 'text/markdown',
      });
    }
  });

  test('a legacy artifact row reads as note / unknown', async () => {
    const { sessionId, chatroomId } = await setup('legacy-read', ['planner']);
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'legacy-group',
        filename: 'legacy.md',
        content: 'written before kinds existed',
        version: 1,
        isLatest: true,
        createdBy: 'legacy-writer',
        createdAt: Date.now(),
      })
    );
    await resyncDocumentHeaders(chatroomId);

    const view = await t.query(api.documents.get, { sessionId, chatroomId, documentId: legacyId });
    expect(view).toMatchObject({ id: legacyId, kind: 'note', ownerRole: 'unknown', version: 1 });

    const listed = await t.query(api.documents.list, { sessionId, chatroomId });
    expect(listed).toContainEqual(expect.objectContaining({ id: legacyId, kind: 'note' }));
  });

  test('refuses a non-author per kind family and writes nothing', async () => {
    const { sessionId, chatroomId } = await setup('non-author', ['product-manager', 'planner']);
    const before = await countArtifacts(chatroomId);

    await expect(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'product-manager',
        kind: 'design',
        content: FREE_FORM,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_DOCUMENT_AUTHOR' } });

    await expect(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'planner',
        kind: 'prd',
        content: VALID_PRD,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_DOCUMENT_AUTHOR' } });

    await expect(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'user',
        kind: 'note',
        content: FREE_FORM,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_ROLE' } });

    expect(await countArtifacts(chatroomId)).toBe(before);
  });

  test('refuses an invalid PRD with line-numbered errors and stores nothing', async () => {
    const { sessionId, chatroomId } = await setup('invalid-prd', ['product-manager']);
    const before = await countArtifacts(chatroomId);

    const missing = await thrownData(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'product-manager',
        kind: 'prd',
        content: PRD_MISSING_IN_SCOPE,
      })
    );
    expect(missing.code).toBe('INVALID_PRD');
    expect(missing.errors).toContainEqual(
      prdError(
        'PRD_SECTION_MISSING',
        PRD_MISSING_IN_SCOPE.split('\n').indexOf('## Out of scope') + 1,
        'Missing required section "## In scope"'
      )
    );

    const badId = await thrownData(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'product-manager',
        kind: 'prd',
        content: VALID_PRD.replace('### R2 —', '### R7 —'),
      })
    );
    expect(badId.code).toBe('INVALID_PRD');
    expect(badId.errors).toContainEqual(
      prdError(
        'PRD_REQUIREMENT_ID_INVALID',
        VALID_PRD.replace('### R2 —', '### R7 —')
          .split('\n')
          .indexOf('### R7 — Resolve a document by id') + 1,
        'Requirement ids must be sequential: expected "R2", got "R7"'
      )
    );

    expect(await countArtifacts(chatroomId)).toBe(before);
  });

  test('a valid PRD stores recoverable requirement ids', async () => {
    const { sessionId, chatroomId } = await setup('prd-ids', ['product-manager']);
    const published = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'prd',
      content: VALID_PRD,
    });
    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', published.documentId));
    const positions = ['### R1 —', '### R2 —', '### R3 —'].map((heading) =>
      stored?.content.indexOf(heading)
    );
    expect(positions.every((position) => position !== undefined && position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(positions);
  });

  test('refuses a publish with no active task for the role', async () => {
    const { sessionId, chatroomId } = await setup('no-task', ['product-manager']);
    const before = await countArtifacts(chatroomId);

    await expect(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'reviewer',
        kind: 'review',
        content: FREE_FORM,
      })
    ).rejects.toMatchObject({ data: { code: 'NO_ACTIVE_TASK' } });

    expect(await countArtifacts(chatroomId)).toBe(before);
  });
});

describe('document timeline events', () => {
  test('publish writes exactly one self-describing row', async () => {
    const { sessionId, chatroomId } = await setup('row-publish', ['architect']);
    const published = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      filename: 'contract.md',
      content: `# Design: contract\n\n${BODY_MARKER}\n`,
    });

    const rows = await documentRows(chatroomId);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.type).toBe('document');
    expect(row.senderRole).toBe('architect');
    expect(row.documentId).toBe(published.documentId);
    expect(row.documentGroupId).toBe(published.groupId);
    expect(row.documentVersion).toBe(1);
    expect(row.documentKind).toBe('design');
    expect(row.documentLabel).toBe('Design: contract');
    expect(row.content).toBe(
      `**Design: contract** (design, version 1)\n\nCite as: ${published.documentId}@1`
    );
    expect(row.content).not.toContain(BODY_MARKER);
    expect(row.taskId).toBeUndefined();
    expect(row.targetRole).toBeUndefined();
    expect(row.taskOriginMessageId).toBeUndefined();
    expect(row.attachedTaskIds).toBeUndefined();
    expect(row.attachedArtifactIds).toBeUndefined();
    expect(row.attachedFileIds).toBeUndefined();
    expect(row.attachedMessageIds).toBeUndefined();
    expect(row.attachedBacklogItemIds).toBeUndefined();

    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', published.documentId));
    // The label is written once and read by every surface: publish writes the same string to
    // the artifact's description and the row's documentLabel.
    expect(stored?.description).toBe('Design: contract');
    expect(rows[0]!.documentLabel).toBe(stored?.description);
  });

  test('publish + two revises yield rows for versions 1, 2, 3 with frozen earlier rows', async () => {
    const { sessionId, chatroomId } = await setup('row-revise', ['architect']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: `# Design: contract\n\n${BODY_MARKER}\n`,
    });

    const v1Row = (await documentRows(chatroomId)).find((row) => row.documentId === v1.documentId);
    const v1Snapshot = structuredClone(v1Row);

    const v2 = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: `# Design: contract, revised\n\n${BODY_MARKER} v2\n`,
    });
    const v2Row = (await documentRows(chatroomId)).find((row) => row.documentId === v2.documentId)!;

    const v3 = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v2.documentId,
      senderRole: 'architect',
      content: `# Design: contract, third\n\n${BODY_MARKER} v3\n`,
    });

    const rows = await documentRows(chatroomId);
    expect(rows.map((row) => row.documentVersion)).toEqual([1, 2, 3]);
    expect(rows.every((row) => row.documentGroupId === v1.groupId)).toBe(true);
    expect(rows.map((row) => row.documentId)).toEqual([
      v1.documentId,
      v2.documentId,
      v3.documentId,
    ]);
    // Re-read v1 after both revises: this is what proves R2's "the earlier row's content,
    // label and version are unchanged". A deep snapshot means an in-place edit is caught too.
    const v1After = (await documentRows(chatroomId)).find(
      (row) => row.documentId === v1.documentId
    );
    expect(v1After).toBeDefined();
    expect(v1After).toEqual(v1Snapshot);
    expect(v2Row.documentLabel).toBe('Design: contract, revised');
    expect(rows.map((row) => row.documentLabel)).toEqual([
      'Design: contract',
      'Design: contract, revised',
      'Design: contract, third',
    ]);
    const descriptions = await t.run(async (ctx) => {
      const found: (string | undefined)[] = [];
      for (const row of rows) {
        found.push((await ctx.db.get('chatroom_artifacts', row.documentId))?.description);
      }
      return found;
    });
    expect(descriptions).toEqual(rows.map((row) => row.documentLabel));
    expect(await groupLatestRows(v1.groupId)).toEqual([v3.documentId]);
  });

  test('a refused publish writes neither row nor artifact', async () => {
    const { sessionId, chatroomId } = await setup('row-publish-refused', ['planner']);
    const artifactsBefore = await countArtifacts(chatroomId);
    const rowsBefore = (await documentRows(chatroomId)).length;

    const attempts: readonly (readonly [string, string, unknown, string])[] = [
      ['planner', 'prd', VALID_PRD, 'INVALID_DOCUMENT_AUTHOR'],
      ['product-manager', 'design', FREE_FORM, 'INVALID_DOCUMENT_AUTHOR'],
      ['planner', 'note', '   \n\t ', 'EMPTY_CONTENT'],
      ['product-manager', 'prd', PRD_MISSING_IN_SCOPE, 'INVALID_PRD'],
    ];

    for (const [role, kind, content, code] of attempts) {
      const refused = await thrownData(
        t.mutation(api.documents.publish, {
          sessionId,
          chatroomId,
          senderRole: role,
          kind: kind as DocumentKind,
          content: content as string,
        })
      );
      expect(refused.code).toBe(code);
    }

    // The reviewer has no seeded task, so the active-task guard refuses last.
    const noTask = await thrownData(
      t.mutation(api.documents.publish, {
        sessionId,
        chatroomId,
        senderRole: 'reviewer',
        kind: 'review',
        content: FREE_FORM,
      })
    );
    expect(noTask.code).toBe('NO_ACTIVE_TASK');

    expect(await countArtifacts(chatroomId)).toBe(artifactsBefore);
    expect((await documentRows(chatroomId)).length).toBe(rowsBefore);
  });

  test('a stale revise writes no artifact and no row', async () => {
    const { sessionId, chatroomId } = await setup('row-revise-stale', ['architect']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });
    await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: 'Second version.\n',
    });
    const artifactsBefore = await countArtifacts(chatroomId);
    const rowsBefore = (await documentRows(chatroomId)).length;

    const stale = await thrownData(
      t.mutation(api.documents.revise, {
        sessionId,
        chatroomId,
        documentId: v1.documentId,
        senderRole: 'architect',
        content: 'A race loser with fresh content.\n',
      })
    );
    expect(stale.code).toBe('STALE_DOCUMENT_VERSION');
    expect(await countArtifacts(chatroomId)).toBe(artifactsBefore);
    expect((await documentRows(chatroomId)).length).toBe(rowsBefore);
  });

  test('plan and grounding publishes add no document row', async () => {
    const { sessionId, chatroomId } = await setup('no-plan-rows', ['architect', 'researcher']);
    await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });
    await t.mutation(api.plans.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      content: PLAN_MARKDOWN,
    });
    await t.mutation(api.groundings.publish, {
      sessionId,
      chatroomId,
      senderRole: 'researcher',
      content: GROUNDING_MARKDOWN,
    });

    const rows = await documentRows(chatroomId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.documentKind).toBe('design');
  });
});

describe('documents.revise', () => {
  test('keeps group, kind, author and filename and leaves one latest row', async () => {
    const { sessionId, chatroomId } = await setup('revise-keeps', ['architect']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      filename: 'contract.md',
      description: 'the contract',
      content: FREE_FORM,
    });

    const v2 = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: 'Revised body.\n',
    });
    expect(v2).toMatchObject({ groupId: v1.groupId, version: 2 });

    const v1Id = v1.documentId;
    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', v2.documentId));
    // A supplied description belongs to the version that supplied it; the revision re-derives
    // the label from its own content (no H1 here, so the inherited filename `contract.md` -> 'contract').
    const v1Stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', v1Id));
    expect(v1Stored?.description).toBe('the contract');
    expect(stored).toMatchObject({
      kind: 'design',
      authorRole: 'architect',
      filename: 'contract.md',
      description: 'contract',
      previousVersionId: v1Id,
      version: 2,
      isLatest: true,
    });
    expect(await groupLatestRows(v1.groupId)).toEqual([v2.documentId]);
  });

  test('revising a superseded id fails STALE_DOCUMENT_VERSION naming the latest id', async () => {
    const { sessionId, chatroomId } = await setup('revise-stale', ['architect']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });
    const v2 = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: 'Second version.\n',
    });

    const stale = await thrownData(
      t.mutation(api.documents.revise, {
        sessionId,
        chatroomId,
        documentId: v1.documentId,
        senderRole: 'architect',
        content: 'A race loser.\n',
      })
    );
    expect(stale.code).toBe('STALE_DOCUMENT_VERSION');
    expect(stale.message).toContain(v2.documentId);
    expect(await groupLatestRows(v1.groupId)).toEqual([v2.documentId]);
  });

  test('a revise by a non-author is refused and the content is unchanged', async () => {
    const { sessionId, chatroomId } = await setup('revise-author', [
      'product-manager',
      'architect',
    ]);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'prd',
      content: VALID_PRD,
    });

    await expect(
      t.mutation(api.documents.revise, {
        sessionId,
        chatroomId,
        documentId: v1.documentId,
        senderRole: 'architect',
        content: VALID_PRD,
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_DOCUMENT_AUTHOR' } });

    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', v1.documentId));
    expect(stored).toMatchObject({ isLatest: true, content: VALID_PRD.trimEnd() });
  });

  test('refuses a revise by another role that may publish the kind, and writes nothing', async () => {
    const { sessionId, chatroomId } = await setup('revise-other-author', [
      'architect',
      'prompt-engineer',
    ]);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });

    await expect(
      t.mutation(api.documents.revise, {
        sessionId,
        chatroomId,
        documentId: v1.documentId,
        senderRole: 'prompt-engineer',
        content: 'A revise by the other design author.\n',
      })
    ).rejects.toMatchObject({ data: { code: 'INVALID_DOCUMENT_AUTHOR' } });

    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', v1.documentId));
    expect(stored).toMatchObject({
      authorRole: 'architect',
      isLatest: true,
      version: 1,
      content: FREE_FORM.trimEnd(),
    });
    expect(await groupLatestRows(v1.groupId)).toEqual([v1.documentId]);
  });

  test('a legacy row with no recorded author stays revisable by any role the matrix allows', async () => {
    const { sessionId, chatroomId } = await setup('revise-legacy-author', ['architect']);
    const legacyId = await t.run((ctx) =>
      ctx.db.insert('chatroom_artifacts', {
        chatroomId,
        artifactGroupId: 'legacy-revise-group',
        filename: 'legacy.md',
        content: 'written before kinds existed',
        version: 1,
        isLatest: true,
        createdBy: 'legacy-writer',
        createdAt: Date.now(),
      })
    );

    const revised = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: legacyId,
      senderRole: 'architect',
      content: 'revised legacy note',
    });

    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', revised.documentId));
    expect(stored).toMatchObject({ version: 2, isLatest: true, content: 'revised legacy note' });
    expect(stored?.authorRole).toBeUndefined();
    expect(stored?.kind).toBeUndefined();
    expect(await groupLatestRows('legacy-revise-group')).toEqual([revised.documentId]);
  });

  test('an invalid revised PRD is refused and v1 stays latest', async () => {
    const { sessionId, chatroomId } = await setup('revise-prd', ['product-manager']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'product-manager',
      kind: 'prd',
      content: VALID_PRD,
    });

    const refused = await thrownData(
      t.mutation(api.documents.revise, {
        sessionId,
        chatroomId,
        documentId: v1.documentId,
        senderRole: 'product-manager',
        content: PRD_MISSING_IN_SCOPE,
      })
    );
    expect(refused.code).toBe('INVALID_PRD');

    const stored = await t.run((ctx) => ctx.db.get('chatroom_artifacts', v1.documentId));
    expect(stored).toMatchObject({ isLatest: true, version: 1, content: VALID_PRD.trimEnd() });
    expect(await groupLatestRows(v1.groupId)).toEqual([v1.documentId]);
  });
});

describe('documents.get', () => {
  test('resolves an artifact id, an older version, a plan and a grounding', async () => {
    const { sessionId, chatroomId } = await setup('resolve', ['architect', 'planner']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });
    const v2 = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: 'Latest body.\n',
    });
    const plan = await t.mutation(api.plans.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      content: PLAN_MARKDOWN,
    });
    const grounding = await t.mutation(api.groundings.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      content: GROUNDING_MARKDOWN,
    });

    const latest = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: v2.documentId,
    });
    expect(latest).toMatchObject({ id: v2.documentId, version: 2, stale: false });

    const older = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
    });
    expect(older).toMatchObject({ id: v2.documentId, version: 2, stale: false });
    expect(older.content).toBe('Latest body.\n'.trimEnd());

    const planView = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: plan.planId,
    });
    expect(planView).toMatchObject({
      kind: 'plan',
      ownerRole: 'architect',
      version: 1,
      supersedes: null,
      supersededBy: null,
    });

    const groundingView = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: grounding.groundingId,
    });
    expect(groundingView).toMatchObject({ kind: 'grounding', ownerRole: 'planner', version: 1 });
  });

  test('returns DOCUMENT_NOT_FOUND for unknown and non-document ids', async () => {
    const { sessionId, chatroomId } = await setup('not-found', ['planner']);
    const messageId = await seedUserMessage(chatroomId);

    for (const documentId of ['not-an-id', messageId]) {
      await expect(
        t.query(api.documents.get, { sessionId, chatroomId, documentId })
      ).rejects.toMatchObject({ data: { code: 'DOCUMENT_NOT_FOUND' } });
    }
  });

  test("another room's document is DOCUMENT_NOT_FOUND", async () => {
    const { sessionId, chatroomId } = await setup('foreign-home', ['architect']);
    const otherRoom = await createPlannerBuilderDuoChatroom(sessionId);
    await seedActiveTask(otherRoom, 'architect');
    const foreign = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId: otherRoom,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });

    await expect(
      t.query(api.documents.get, { sessionId, chatroomId, documentId: foreign.documentId })
    ).rejects.toMatchObject({ data: { code: 'DOCUMENT_NOT_FOUND' } });
  });

  test('reports stale when the cited version differs', async () => {
    const { sessionId, chatroomId } = await setup('stale-flag', ['architect']);
    const v1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });
    const v2 = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: v1.documentId,
      senderRole: 'architect',
      content: 'Latest body.\n',
    });

    const stale = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: v2.documentId,
      expectVersion: 1,
    });
    expect(stale).toMatchObject({ stale: true, latestVersion: 2, content: 'Latest body.' });

    const current = await t.query(api.documents.get, {
      sessionId,
      chatroomId,
      documentId: v2.documentId,
      expectVersion: 2,
    });
    expect(current.stale).toBe(false);
  });
});

describe('documents.list', () => {
  test('lists latest rows newest first, filters by kind and clamps the limit', async () => {
    const { sessionId, chatroomId } = await setup('list', ['architect', 'planner']);
    const note1 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      kind: 'note',
      content: 'first note',
    });
    const note2 = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'planner',
      kind: 'note',
      content: 'second note',
    });
    const design = await t.mutation(api.documents.publish, {
      sessionId,
      chatroomId,
      senderRole: 'architect',
      kind: 'design',
      content: FREE_FORM,
    });

    await t.run(async (ctx) => {
      await ctx.db.patch('chatroom_artifacts', note1.documentId, { createdAt: 1000 });
      await ctx.db.patch('chatroom_artifacts', note2.documentId, { createdAt: 2000 });
      await ctx.db.patch('chatroom_artifacts', design.documentId, { createdAt: 3000 });
    });
    await resyncDocumentHeaders(chatroomId);

    const all = await t.query(api.documents.list, { sessionId, chatroomId });
    expect(all.map((row) => row.id)).toEqual([
      design.documentId,
      note2.documentId,
      note1.documentId,
    ]);

    const notes = await t.query(api.documents.list, { sessionId, chatroomId, kind: 'note' });
    expect(notes.map((row) => row.id)).toEqual([note2.documentId, note1.documentId]);

    const revised = await t.mutation(api.documents.revise, {
      sessionId,
      chatroomId,
      documentId: note1.documentId,
      senderRole: 'planner',
      content: 'first note, revised',
    });
    const afterRevise = await t.query(api.documents.list, { sessionId, chatroomId, kind: 'note' });
    expect(afterRevise.map((row) => row.id)).toContain(revised.documentId);
    expect(afterRevise.map((row) => row.id)).not.toContain(note1.documentId);

    await t.run(async (ctx) => {
      for (let index = 0; index < 120; index++) {
        await ctx.db.insert('chatroom_artifacts', {
          chatroomId,
          artifactGroupId: `bulk-${index}`,
          kind: 'note',
          filename: `bulk-${index}.md`,
          content: 'bulk',
          version: 1,
          isLatest: true,
          createdBy: 'bulk-writer',
          createdAt: 10_000 + index,
        });
      }
    });
    await resyncDocumentHeaders(chatroomId);
    const clamped = await t.query(api.documents.list, { sessionId, chatroomId, limit: 500 });
    expect(clamped).toHaveLength(100);
  });
});
