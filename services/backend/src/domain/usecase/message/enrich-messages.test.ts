import { describe, expect, it, vi } from 'vitest';

import { DOCUMENT_EXCERPT_MARKER } from './document-history';
import { enrichMessages } from './enrich-messages';
import type { Doc } from '../../../../convex/_generated/dataModel';
import type { QueryCtx } from '../../../../convex/_generated/server';

const ROOM = 'room-1' as Doc<'chatroom_artifacts'>['chatroomId'];
const FOREIGN_ROOM = 'room-foreign' as Doc<'chatroom_artifacts'>['chatroomId'];
const FOREIGN_MARKER = 'FOREIGN-BODY-NEVER-LEAVES-THE-ROOM';

function artifact(id: string, overrides: Record<string, unknown> = {}): Doc<'chatroom_artifacts'> {
  return {
    _id: id,
    _creationTime: 1,
    chatroomId: ROOM,
    artifactGroupId: `group-${id}`,
    kind: 'design',
    authorRole: 'architect',
    filename: `${id}.md`,
    description: `label ${id}`,
    content: `body of ${id}`,
    version: 1,
    isLatest: true,
    createdBy: 'architect',
    createdAt: 1,
    ...overrides,
  } as unknown as Doc<'chatroom_artifacts'>;
}

function documentRow(
  id: string,
  creationTime: number,
  overrides: Record<string, unknown> = {}
): Doc<'chatroom_messages'> {
  return {
    _id: id,
    _creationTime: creationTime,
    chatroomId: ROOM,
    senderRole: 'architect',
    type: 'document',
    content: `**label ${id}** (design, version 1)\n\nCite as: ${id}@1`,
    documentId: id,
    documentGroupId: `group-${id}`,
    documentVersion: 1,
    documentKind: 'design',
    documentLabel: `label ${id}`,
    ...overrides,
  } as unknown as Doc<'chatroom_messages'>;
}

interface FakeDb {
  artifacts: Record<string, Doc<'chatroom_artifacts'>>;
  /** group id → the group's latest row */
  latestByGroup: Record<string, Doc<'chatroom_artifacts'>>;
}

function fakeDb(db: FakeDb) {
  const get = vi.fn(async (table: string, id: string) => {
    if (table === 'chatroom_artifacts') return db.artifacts[id] ?? null;
    return null;
  });
  const query = vi.fn((table: string) => ({
    withIndex: (_name: string, build: (q: unknown) => unknown) => {
      const conditions: [string, unknown][] = [];
      const eq = (field: string, value: unknown) => {
        conditions.push([field, value]);
        return { eq };
      };
      build({ eq });
      return {
        first: async () => {
          if (table !== 'chatroom_artifacts') return null;
          const group = conditions.find(([field]) => field === 'artifactGroupId')?.[1];
          return db.latestByGroup[String(group)] ?? null;
        },
      };
    },
  }));
  return { ctx: { db: { get, query } } as unknown as QueryCtx, get, query };
}

describe('enrichMessages document bodies', () => {
  it('resolves attachedArtifactIds onto attachedDocuments without a body', async () => {
    const { ctx } = fakeDb({ artifacts: { a1: artifact('a1') }, latestByGroup: {} });
    const row = documentRow('m1', 1, {
      type: 'message',
      documentId: undefined,
      documentGroupId: undefined,
      documentVersion: undefined,
      documentKind: undefined,
      documentLabel: undefined,
      attachedArtifactIds: ['a1'],
    });

    const [wire] = await enrichMessages(ctx, [row], { documents: true });

    expect(wire?.attachedDocuments).toEqual([
      {
        status: 'available',
        _id: 'a1',
        kind: 'design',
        label: 'label a1',
        authorRole: 'architect',
        version: 1,
        currentVersion: null,
      },
    ]);
    const reference = wire?.attachedDocuments?.[0];
    expect(reference).not.toHaveProperty('filename');
    expect(reference).not.toHaveProperty('description');
    expect(reference).not.toHaveProperty('mimeType');
    expect(wire?.documentBody).toBeUndefined();
  });

  it('states the current version beside a superseded document reference', async () => {
    const pinned = artifact('v2', {
      version: 2,
      isLatest: false,
      artifactGroupId: 'group-1',
    });
    const latest = artifact('v3', {
      version: 3,
      isLatest: true,
      artifactGroupId: 'group-1',
    });
    const { ctx } = fakeDb({
      artifacts: { v2: pinned },
      latestByGroup: { 'group-1': latest },
    });
    const row = documentRow('m1', 1, {
      type: 'handoff',
      documentId: undefined,
      documentGroupId: undefined,
      documentVersion: undefined,
      documentKind: undefined,
      documentLabel: undefined,
      attachedArtifactIds: ['v2'],
    });

    const [wire] = await enrichMessages(ctx, [row]);

    expect(wire?.attachedDocuments).toEqual([
      {
        status: 'available',
        _id: 'v2',
        kind: 'design',
        label: 'label v2',
        authorRole: 'architect',
        version: 2,
        currentVersion: 3,
      },
    ]);
  });

  it('states a missing document reference instead of throwing', async () => {
    const { ctx } = fakeDb({ artifacts: {}, latestByGroup: {} });
    const row = documentRow('m1', 1, {
      type: 'handoff',
      documentId: undefined,
      documentGroupId: undefined,
      documentVersion: undefined,
      documentKind: undefined,
      documentLabel: undefined,
      attachedArtifactIds: ['gone'],
    });

    const [wire] = await enrichMessages(ctx, [row]);

    expect(wire?.attachedDocuments).toEqual([{ status: 'missing', _id: 'gone' }]);
  });

  it('states a foreign document reference without leaking its row', async () => {
    const foreign = artifact('foreign', {
      chatroomId: FOREIGN_ROOM,
      filename: `${FOREIGN_MARKER}.md`,
      description: FOREIGN_MARKER,
    });
    const { ctx } = fakeDb({ artifacts: { foreign }, latestByGroup: {} });
    const row = documentRow('m1', 1, {
      type: 'handoff',
      documentId: undefined,
      documentGroupId: undefined,
      documentVersion: undefined,
      documentKind: undefined,
      documentLabel: undefined,
      attachedArtifactIds: ['foreign'],
    });

    const [wire] = await enrichMessages(ctx, [row]);

    expect(wire?.attachedDocuments).toEqual([{ status: 'foreign', _id: 'foreign' }]);
    expect(JSON.stringify(wire?.attachedDocuments)).not.toContain(FOREIGN_MARKER);
  });

  it('reads no artifact and adds no documentBody by default', async () => {
    const { ctx, get } = fakeDb({ artifacts: { m1: artifact('m1') }, latestByGroup: {} });

    const [wire] = await enrichMessages(ctx, [documentRow('m1', 1)]);

    expect(get).not.toHaveBeenCalledWith('chatroom_artifacts', expect.anything());
    expect(wire?.documentBody).toBeUndefined();
  });

  it('renders the pinned version excerpt and the current version when asked', async () => {
    const content = `# Release notes\n\n${'Body paragraph. '.repeat(300)}`;
    const { ctx } = fakeDb({
      artifacts: { m1: artifact('m1', { content, version: 2, isLatest: true }) },
      latestByGroup: {},
    });

    const [wire] = await enrichMessages(ctx, [documentRow('m1', 1, { documentVersion: 2 })], {
      documents: true,
    });

    expect(wire?.documentBody).toMatchObject({
      status: 'rendered',
      version: 2,
      currentVersion: 2,
      truncated: true,
    });
    const body = wire?.documentBody;
    if (body?.status !== 'rendered') throw new Error('expected a rendered body');
    expect(content.startsWith(body.text.replace('\n\n[… truncated …]', ''))).toBe(true);
  });

  it('states the group latest beside a pinned row that is not latest', async () => {
    const pinned = artifact('v1', { version: 1, isLatest: false, artifactGroupId: 'group-1' });
    const latest = artifact('v2', { version: 2, isLatest: true, artifactGroupId: 'group-1' });
    const { ctx, query } = fakeDb({
      artifacts: { v1: pinned },
      latestByGroup: { 'group-1': latest },
    });

    const [wire] = await enrichMessages(ctx, [documentRow('v1', 1, { documentVersion: 1 })], {
      documents: true,
    });

    expect(wire?.documentBody).toMatchObject({ status: 'rendered', version: 1, currentVersion: 2 });
    expect(query).toHaveBeenCalled();
  });

  it('does not look up the group when the pinned row is latest', async () => {
    const { ctx, query } = fakeDb({
      artifacts: { m1: artifact('m1', { version: 3, isLatest: true }) },
      latestByGroup: {},
    });

    const [wire] = await enrichMessages(ctx, [documentRow('m1', 1, { documentVersion: 3 })], {
      documents: true,
    });

    expect(wire?.documentBody).toMatchObject({
      status: 'rendered',
      version: 3,
      currentVersion: 3,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('states a missing artifact as unavailable instead of throwing', async () => {
    const { ctx } = fakeDb({ artifacts: {}, latestByGroup: {} });

    const [wire] = await enrichMessages(ctx, [documentRow('missing', 1, { documentVersion: 7 })], {
      documents: true,
    });

    expect(wire?.documentBody).toEqual({ status: 'unavailable', version: 7 });
  });

  it('never leaks a foreign room artifact body', async () => {
    const foreign = artifact('foreign', {
      chatroomId: FOREIGN_ROOM,
      content: FOREIGN_MARKER,
      description: FOREIGN_MARKER,
    });
    const { ctx } = fakeDb({ artifacts: { foreign }, latestByGroup: {} });

    const [wire] = await enrichMessages(ctx, [documentRow('foreign', 1)], { documents: true });

    expect(wire?.documentBody).toEqual({ status: 'unavailable', version: 1 });
    expect(JSON.stringify(wire)).not.toContain(FOREIGN_MARKER);
  });

  it('reads at most six artifacts per set and marks the rest not rendered', async () => {
    const artifacts: Record<string, Doc<'chatroom_artifacts'>> = {};
    const rows: Doc<'chatroom_messages'>[] = [];
    for (let index = 1; index <= 8; index += 1) {
      artifacts[`m${index}`] = artifact(`m${index}`, { content: `body ${index}` });
      rows.push(documentRow(`m${index}`, index));
    }
    const { ctx, get } = fakeDb({ artifacts, latestByGroup: {} });

    const wire = await enrichMessages(ctx, rows, { documents: true });

    const reads = get.mock.calls.filter(([table]) => table === 'chatroom_artifacts');
    expect(reads).toHaveLength(6);
    expect(wire.slice(0, 2).map((message) => message.documentBody)).toEqual([
      { status: 'not-rendered', version: 1 },
      { status: 'not-rendered', version: 1 },
    ]);
    expect(wire.slice(2).every((message) => message.documentBody?.status === 'rendered')).toBe(
      true
    );
  });

  it('leaves a non-document row in the same batch untouched', async () => {
    const { ctx } = fakeDb({ artifacts: { m1: artifact('m1') }, latestByGroup: {} });
    const plain = documentRow('plain', 2, {
      type: 'message',
      content: 'hello',
      documentId: undefined,
      documentGroupId: undefined,
      documentVersion: undefined,
      documentKind: undefined,
      documentLabel: undefined,
    });

    const wire = await enrichMessages(ctx, [documentRow('m1', 1), plain], { documents: true });

    expect(wire[1]).not.toHaveProperty('documentBody');
    expect(wire[1]?.content).toBe('hello');
  });
});

describe('enrichMessages document previews', () => {
  it('reads nothing and adds no preview when the flag is off', async () => {
    const { ctx, get } = fakeDb({ artifacts: { m1: artifact('m1') }, latestByGroup: {} });

    const [off] = await enrichMessages(ctx, [documentRow('m1', 1)], {});
    const [explicitOff] = await enrichMessages(ctx, [documentRow('m1', 1)], {
      documentPreviews: false,
    });

    const reads = get.mock.calls.filter(([table]) => table === 'chatroom_artifacts');
    expect(reads).toHaveLength(0);
    expect(off?.documentPreview).toBeUndefined();
    expect(off?.documentBody).toBeUndefined();
    expect(explicitOff?.documentPreview).toBeUndefined();
    expect(explicitOff?.documentBody).toBeUndefined();
  });

  it('reads exactly six newest eligible rows and no group latest', async () => {
    const artifacts: Record<string, Doc<'chatroom_artifacts'>> = {};
    const rows: Doc<'chatroom_messages'>[] = [];
    for (let index = 1; index <= 8; index += 1) {
      artifacts[`m${index}`] = artifact(`m${index}`, {
        content: `body ${index}`,
        isLatest: false,
      });
      rows.push(documentRow(`m${index}`, index));
    }
    const { ctx, get, query } = fakeDb({
      artifacts,
      latestByGroup: { 'group-2': artifact('v2', { version: 2 }) },
    });

    const wire = await enrichMessages(ctx, rows, { documentPreviews: true });

    const reads = get.mock.calls.filter(([table]) => table === 'chatroom_artifacts');
    expect(reads).toHaveLength(6);
    expect(query).not.toHaveBeenCalled();
    expect(wire.slice(0, 2).map((message) => message.documentPreview)).toEqual([
      undefined,
      undefined,
    ]);
    expect(wire.slice(2).every((message) => message.documentPreview !== undefined)).toBe(true);
    for (const message of wire.slice(0, 2)) {
      expect(message.documentLabel).toBeDefined();
      expect(message.content).toContain('Cite as:');
      expect(message.documentVersion).toBe(1);
    }
  });

  it('caps previews per item and per set without a history marker', async () => {
    const artifacts: Record<string, Doc<'chatroom_artifacts'>> = {};
    const rows: Doc<'chatroom_messages'>[] = [];
    for (let index = 1; index <= 6; index += 1) {
      artifacts[`m${index}`] = artifact(`m${index}`, { content: 'x'.repeat(5000) });
      rows.push(documentRow(`m${index}`, index));
    }
    const { ctx } = fakeDb({ artifacts, latestByGroup: {} });

    const wire = await enrichMessages(ctx, rows, { documentPreviews: true });

    const previews = wire.flatMap((message) =>
      message.documentPreview === undefined ? [] : [message.documentPreview]
    );
    expect(previews).toHaveLength(6);
    for (const preview of previews) expect(preview.text.length).toBeLessThanOrEqual(240);
    expect(previews.reduce((sum, preview) => sum + preview.text.length, 0)).toBeLessThanOrEqual(
      1440
    );
    expect(JSON.stringify(wire)).not.toContain(DOCUMENT_EXCERPT_MARKER);
  });

  it('drops a leading H1 and keeps a leading H2', async () => {
    const h1 = fakeDb({
      artifacts: { m1: artifact('m1', { content: '# Release notes\n\nBody paragraph.' }) },
      latestByGroup: {},
    });
    const [h1Wire] = await enrichMessages(h1.ctx, [documentRow('m1', 1)], {
      documentPreviews: true,
    });
    expect(h1Wire?.documentPreview).toEqual({
      version: 1,
      text: 'Body paragraph.',
      truncated: false,
    });

    const h2 = fakeDb({
      artifacts: { m2: artifact('m2', { content: '## Verdict\n\nPASS — two findings.' }) },
      latestByGroup: {},
    });
    const [h2Wire] = await enrichMessages(h2.ctx, [documentRow('m2', 1)], {
      documentPreviews: true,
    });
    expect(h2Wire?.documentPreview?.text.startsWith('## Verdict')).toBe(true);
  });

  it('repairs a surrogate pair split by the cut', async () => {
    const content = `${'a'.repeat(239)}😀${'b'.repeat(100)}`;
    const { ctx } = fakeDb({
      artifacts: { m1: artifact('m1', { content }) },
      latestByGroup: {},
    });

    const [wire] = await enrichMessages(ctx, [documentRow('m1', 1)], { documentPreviews: true });

    expect(wire?.documentPreview?.text).toBe('a'.repeat(239));
    expect(wire?.documentPreview?.truncated).toBe(true);
    const text = wire?.documentPreview?.text ?? '';
    expect(text.charCodeAt(text.length - 1)).toBeLessThan(0xd800);
  });

  it('keeps an authored marker in an untruncated source', async () => {
    const content = `Note: ${DOCUMENT_EXCERPT_MARKER} is the history marker.`;
    const { ctx } = fakeDb({
      artifacts: { m1: artifact('m1', { content }) },
      latestByGroup: {},
    });

    const [wire] = await enrichMessages(ctx, [documentRow('m1', 1)], { documentPreviews: true });

    expect(wire?.documentPreview?.text).toContain(DOCUMENT_EXCERPT_MARKER);
    expect(wire?.documentPreview?.truncated).toBe(false);
  });

  it('omits the field for blank and title-only sources', async () => {
    const blank = fakeDb({
      artifacts: { m1: artifact('m1', { content: '   \n\n\t\n' }) },
      latestByGroup: {},
    });
    const [blankWire] = await enrichMessages(blank.ctx, [documentRow('m1', 1)], {
      documentPreviews: true,
    });
    expect(blankWire?.documentPreview).toBeUndefined();
    expect(blankWire?.documentLabel).toBe('label m1');
    expect(blankWire?.content).toContain('Cite as:');

    const titleOnly = fakeDb({
      artifacts: { m1: artifact('m1', { content: '# Only a title\n' }) },
      latestByGroup: {},
    });
    const [titleWire] = await enrichMessages(titleOnly.ctx, [documentRow('m1', 1)], {
      documentPreviews: true,
    });
    expect(titleWire?.documentPreview).toBeUndefined();
    expect(titleWire?.documentLabel).toBe('label m1');
    expect(titleWire?.content).toContain('Cite as:');
  });

  it('omits the field for missing, foreign and version-mismatched artifacts', async () => {
    const foreign = artifact('foreign', {
      chatroomId: FOREIGN_ROOM,
      content: FOREIGN_MARKER,
    });
    const mismatched = artifact('mismatch', { version: 2, content: 'Version two.' });
    const { ctx } = fakeDb({
      artifacts: { foreign, mismatch: mismatched },
      latestByGroup: {},
    });

    const wire = await enrichMessages(
      ctx,
      [
        documentRow('missing', 1),
        documentRow('foreign', 2),
        documentRow('mismatch', 3, { documentVersion: 1 }),
      ],
      { documentPreviews: true }
    );

    for (const message of wire) expect(message.documentPreview).toBeUndefined();
    expect(JSON.stringify(wire)).not.toContain(FOREIGN_MARKER);
    expect(JSON.stringify(wire)).not.toContain('Version two.');
  });

  it('previews the pinned version, never the group latest', async () => {
    const v1 = artifact('v1', {
      version: 1,
      isLatest: false,
      artifactGroupId: 'group-release',
      content: 'Version one body.',
    });
    const v2 = artifact('v2', {
      version: 2,
      isLatest: true,
      artifactGroupId: 'group-release',
      content: 'Version two body.',
    });
    const { ctx, query } = fakeDb({
      artifacts: { v1 },
      latestByGroup: { 'group-release': v2 },
    });

    const [wire] = await enrichMessages(ctx, [documentRow('v1', 1, { documentVersion: 1 })], {
      documentPreviews: true,
    });

    expect(wire?.documentPreview).toEqual({
      version: 1,
      text: 'Version one body.',
      truncated: false,
    });
    expect(query).not.toHaveBeenCalled();
    expect(JSON.stringify(wire)).not.toContain('Version two');
  });

  it('costs no read for rows that are not readable documents', async () => {
    const { ctx, get } = fakeDb({ artifacts: { m1: artifact('m1') }, latestByGroup: {} });
    const plain = documentRow('plain', 2, {
      type: 'message',
      content: 'hello',
      documentId: undefined,
      documentGroupId: undefined,
      documentVersion: undefined,
      documentKind: undefined,
      documentLabel: undefined,
    });
    const legacy = documentRow('legacy', 3, {
      documentId: undefined,
      documentVersion: undefined,
    });

    const wire = await enrichMessages(ctx, [plain, legacy], { documentPreviews: true });

    const reads = get.mock.calls.filter(([table]) => table === 'chatroom_artifacts');
    expect(reads).toHaveLength(0);
    expect(wire.every((message) => message.documentPreview === undefined)).toBe(true);
  });

  it('resolves history bodies only when both options are set', async () => {
    const artifacts: Record<string, Doc<'chatroom_artifacts'>> = {};
    const rows: Doc<'chatroom_messages'>[] = [];
    for (let index = 1; index <= 8; index += 1) {
      artifacts[`m${index}`] = artifact(`m${index}`, {
        content: `# Doc\n\n${'x'.repeat(3000)}`,
        isLatest: true,
      });
      rows.push(documentRow(`m${index}`, index));
    }
    const { ctx, get } = fakeDb({ artifacts, latestByGroup: {} });

    const wire = await enrichMessages(ctx, rows, {
      documents: true,
      documentPreviews: true,
    });

    const reads = get.mock.calls.filter(([table]) => table === 'chatroom_artifacts');
    expect(reads).toHaveLength(6);
    expect(wire.every((message) => message.documentBody !== undefined)).toBe(true);
    expect(wire.every((message) => message.documentPreview === undefined)).toBe(true);
  });
});
