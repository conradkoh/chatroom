import { describe, expect, test } from 'vitest';

import { t } from '../test.setup';
import { api } from './_generated/api';
import { createCliSession, setupFileUser } from '../tests/helpers/fileAttachmentUsage';
import { createTestSession } from '../tests/helpers/integration';

async function setupUser(suffix: string) {
  return createTestSession(`codesketch-spec-${suffix}`);
}

describe('codesketches drafts', () => {
  test('create, write, list, get, copy, delete', async () => {
    const { sessionId } = await setupUser('crud');
    const { draftId } = await t.mutation(api.codesketches.createDraft, {
      sessionId,
      name: 'Sketch A',
      entries: [{ kind: 'file', path: 'a.ts', content: 'hello' }],
    });
    const got = await t.query(api.codesketches.getDraft, { sessionId, draftId });
    expect(got.name).toBe('Sketch A');
    expect(got.fileCount).toBe(1);
    expect(got.contentChars).toBe(5);

    const written = await t.mutation(api.codesketches.writeDraft, {
      sessionId,
      draftId,
      name: 'Sketch B',
      entries: [{ kind: 'file', path: 'b.py', content: 'pass' }],
    });
    expect(written.fileCount).toBe(1);

    const { draftId: copyId } = await t.mutation(api.codesketches.copyDraft, {
      sessionId,
      draftId,
    });
    const copy = await t.query(api.codesketches.getDraft, { sessionId, draftId: copyId });
    expect(copy.name).toBe('Sketch B (copy)');

    const list = await t.query(api.codesketches.listDrafts, { sessionId });
    expect(list.length).toBe(2);

    await t.mutation(api.codesketches.deleteDraft, { sessionId, draftId: copyId });
    await expect(
      t.query(api.codesketches.getDraft, { sessionId, draftId: copyId })
    ).rejects.toMatchObject({ data: { code: 'CODESKETCH_NOT_FOUND' } });
    // Deleting a missing draft is a no-op success.
    await expect(
      t.mutation(api.codesketches.deleteDraft, { sessionId, draftId: copyId })
    ).resolves.toEqual({ deleted: false });
  });

  test('too large content throws CODESKETCH_TOO_LARGE', async () => {
    const { sessionId } = await setupUser('large');
    await expect(
      t.mutation(api.codesketches.createDraft, {
        sessionId,
        name: 'Big',
        entries: [{ kind: 'file', path: 'big.ts', content: 'x'.repeat(131_073) }],
      })
    ).rejects.toMatchObject({ data: { code: 'CODESKETCH_TOO_LARGE' } });
  });

  test('too many entries throws CODESKETCH_TOO_MANY_ENTRIES', async () => {
    const { sessionId } = await setupUser('many');
    const entries = Array.from({ length: 101 }, (_, i) => ({
      kind: 'file' as const,
      path: `f${i}.ts`,
      content: '',
    }));
    await expect(
      t.mutation(api.codesketches.createDraft, { sessionId, name: 'Many', entries })
    ).rejects.toMatchObject({ data: { code: 'CODESKETCH_TOO_MANY_ENTRIES' } });
  });

  test('duplicate path and dotdot throw CODESKETCH_INVALID', async () => {
    const { sessionId } = await setupUser('invalid');
    await expect(
      t.mutation(api.codesketches.createDraft, {
        sessionId,
        name: 'Dup',
        entries: [
          { kind: 'file', path: 'a.ts', content: '' },
          { kind: 'file', path: 'a.ts', content: 'x' },
        ],
      })
    ).rejects.toMatchObject({ data: { code: 'CODESKETCH_INVALID' } });
    await expect(
      t.mutation(api.codesketches.createDraft, {
        sessionId,
        name: 'Escape',
        entries: [{ kind: 'file', path: '../x.ts', content: '' }],
      })
    ).rejects.toMatchObject({ data: { code: 'CODESKETCH_INVALID' } });
  });

  test('foreign draft is ACCESS_DENIED for write, delete and copy', async () => {
    const owner = await setupUser('owner');
    const other = await setupUser('other');
    const { draftId } = await t.mutation(api.codesketches.createDraft, {
      sessionId: owner.sessionId,
      name: 'Mine',
    });
    await expect(
      t.mutation(api.codesketches.writeDraft, {
        sessionId: other.sessionId,
        draftId,
        name: 'Hijack',
        entries: [],
      })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
    await expect(
      t.mutation(api.codesketches.copyDraft, { sessionId: other.sessionId, draftId })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
    await expect(
      t.mutation(api.codesketches.deleteDraft, { sessionId: other.sessionId, draftId })
    ).rejects.toMatchObject({ data: { code: 'ACCESS_DENIED' } });
  });

  test('51st draft throws CODESKETCH_DRAFT_LIMIT_REACHED', async () => {
    const { sessionId } = await setupUser('limit');
    for (let i = 0; i < 50; i++) {
      await t.mutation(api.codesketches.createDraft, { sessionId, name: `D${i}` });
    }
    await expect(
      t.mutation(api.codesketches.createDraft, { sessionId, name: 'One too many' })
    ).rejects.toMatchObject({ data: { code: 'CODESKETCH_DRAFT_LIMIT_REACHED' } });
  });

  test('cli session gets WEB_SESSION_REQUIRED', async () => {
    const user = await setupFileUser('codesketch-cli-check');
    const cliSessionId = await createCliSession(user);
    await expect(
      t.query(api.codesketches.listDrafts, { sessionId: cliSessionId })
    ).rejects.toMatchObject({ data: { code: 'WEB_SESSION_REQUIRED' } });
  });
});
