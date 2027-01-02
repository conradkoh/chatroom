import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  deepseekMainRoomSessionKey,
  readDeepseekMainRoomSession,
  writeDeepseekMainRoomSession,
} from './deepseek-main-room-session-store.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-main-room-store-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

const CONTEXT = { chatroomId: 'room-1', role: 'planner', workingDir: '/work/repo' };

describe('deepseekMainRoomSessionKey', () => {
  it('hashes the chatroom, lowercase role, and working directory', () => {
    const key = deepseekMainRoomSessionKey(CONTEXT);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(deepseekMainRoomSessionKey({ ...CONTEXT, role: 'PLANNER' })).toBe(key);
    expect(deepseekMainRoomSessionKey({ ...CONTEXT, role: 'PLANNER' })).toBe(
      deepseekMainRoomSessionKey({ ...CONTEXT, role: 'planner' })
    );
  });

  it('changes with the chatroom, role, or working directory', () => {
    const base = deepseekMainRoomSessionKey(CONTEXT);
    expect(deepseekMainRoomSessionKey({ ...CONTEXT, chatroomId: 'room-2' })).not.toBe(base);
    expect(deepseekMainRoomSessionKey({ ...CONTEXT, role: 'builder' })).not.toBe(base);
    expect(deepseekMainRoomSessionKey({ ...CONTEXT, workingDir: '/work/other' })).not.toBe(base);
  });
});

describe('main-room session store', () => {
  it('round-trips a record with and without reasoning effort', async () => {
    const dshHome = await tempDir();
    const key = deepseekMainRoomSessionKey(CONTEXT);

    await writeDeepseekMainRoomSession(dshHome, key, {
      sessionId: 'session-1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    });
    await expect(readDeepseekMainRoomSession(dshHome, key)).resolves.toEqual({
      sessionId: 'session-1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    });

    await writeDeepseekMainRoomSession(dshHome, key, {
      sessionId: 'session-2',
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
    });
    await expect(readDeepseekMainRoomSession(dshHome, key)).resolves.toEqual({
      sessionId: 'session-2',
      provider: 'chatroom-local-ai-gateway',
      model: 'deepseek-v4.1-flash',
    });
  });

  it('writes atomically at owner-only modes without leaving temp files', async () => {
    const dshHome = await tempDir();
    const key = deepseekMainRoomSessionKey(CONTEXT);
    await writeDeepseekMainRoomSession(dshHome, key, {
      sessionId: 'session-1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    await writeDeepseekMainRoomSession(dshHome, key, {
      sessionId: 'session-2',
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
    });

    const sessionsDir = join(dshHome, 'main-room', 'sessions');
    expect((await fs.stat(sessionsDir)).mode & 0o777).toBe(0o700);
    const path = join(sessionsDir, `${key}.json`);
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
    await expect(fs.readdir(sessionsDir)).resolves.toEqual([`${key}.json`]);
  });

  it('returns undefined for a missing record', async () => {
    const dshHome = await tempDir();
    const key = deepseekMainRoomSessionKey(CONTEXT);
    await expect(readDeepseekMainRoomSession(dshHome, key)).resolves.toBeUndefined();
  });

  it('returns undefined for corrupt JSON', async () => {
    const dshHome = await tempDir();
    const key = deepseekMainRoomSessionKey(CONTEXT);
    await writeDeepseekMainRoomSession(dshHome, key, {
      sessionId: 'session-1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    const path = join(dshHome, 'main-room', 'sessions', `${key}.json`);
    await fs.writeFile(path, '{not json');
    await expect(readDeepseekMainRoomSession(dshHome, key)).resolves.toBeUndefined();
  });

  it.each([
    ['null', 'null'],
    ['an array', '[]'],
    ['a string', '"session-1"'],
    [
      'missing sessionId',
      JSON.stringify({ provider: 'deepseek-official', model: 'deepseek-flash' }),
    ],
    [
      'a non-string provider',
      JSON.stringify({ sessionId: 's', provider: 7, model: 'deepseek-flash' }),
    ],
    [
      'an empty model',
      JSON.stringify({ sessionId: 's', provider: 'deepseek-official', model: '' }),
    ],
    [
      'a non-string reasoningEffort',
      JSON.stringify({
        sessionId: 's',
        provider: 'deepseek-official',
        model: 'deepseek-flash',
        reasoningEffort: 3,
      }),
    ],
  ])('returns undefined for an invalid record: %s', async (_label, contents) => {
    const dshHome = await tempDir();
    const key = deepseekMainRoomSessionKey(CONTEXT);
    await writeDeepseekMainRoomSession(dshHome, key, {
      sessionId: 'session-1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    });
    const path = join(dshHome, 'main-room', 'sessions', `${key}.json`);
    await fs.writeFile(path, contents);
    await expect(readDeepseekMainRoomSession(dshHome, key)).resolves.toBeUndefined();
  });

  it('returns undefined when the record path is unreadable', async () => {
    const dshHome = await tempDir();
    const key = deepseekMainRoomSessionKey(CONTEXT);
    const sessionsDir = join(dshHome, 'main-room', 'sessions');
    await fs.mkdir(join(sessionsDir, `${key}.json`), { recursive: true });
    await expect(readDeepseekMainRoomSession(dshHome, key)).resolves.toBeUndefined();
  });
});
