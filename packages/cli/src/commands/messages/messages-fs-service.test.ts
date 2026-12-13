import { describe, expect, test } from 'vitest';

import { messageFilename } from './messages-fs-service.js';

const sampleMsg = {
  _id: 'msg-123',
  _creationTime: 1_700_000_000_000,
  senderRole: 'planner',
  type: 'message',
  content: 'Hello world',
};

const fullMsg = {
  ...sampleMsg,
  targetRole: 'builder',
};

describe('messageFilename', () => {
  test('sorts descending by date (newer = lexicographically smaller prefix)', () => {
    const older = messageFilename({ ...sampleMsg, _creationTime: 1_700_000_000_000 });
    const newer = messageFilename({
      ...sampleMsg,
      _id: 'msg-new',
      _creationTime: 1_800_000_000_000,
    });
    expect(newer < older).toBe(true);
  });

  test('includes sender and receiver roles', () => {
    const name = messageFilename({ ...fullMsg });
    expect(name).toContain('planner-to-builder');
  });

  test('uses "all" when no targetRole', () => {
    const name = messageFilename(sampleMsg);
    expect(name).toContain('planner-to-all');
  });
});

test('appends entries in order and renames the completed manifest', async () => {
  const { mkdtemp, readFile, rm, access } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Effect } = await import('effect');
  const { MessagesFsService, MessagesFsServiceLive } = await import('./messages-fs-service.js');
  const dir = await mkdtemp(join(tmpdir(), 'messages-fs-'));
  try {
    const partial = join(dir, 'manifest.json.partial');
    const final = join(dir, 'manifest.json');
    await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* MessagesFsService;
        yield* fs.writeFile(partial, 'first');
        yield* fs.appendFile(partial, 'second');
        yield* fs.appendFile(partial, 'third');
        yield* fs.rename(partial, final);
      }).pipe(Effect.provide(MessagesFsServiceLive))
    );
    expect(await readFile(final, 'utf8')).toBe('firstsecondthird');
    await expect(access(partial)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
