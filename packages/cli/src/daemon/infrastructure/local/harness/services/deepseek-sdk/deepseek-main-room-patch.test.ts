import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  DEEPSEEK_MAIN_ROOM_PATCH_ID,
  DEEPSEEK_MAIN_ROOM_PERMISSION_MODE,
  removeDeepseekMainRoomPatch,
  writeDeepseekMainRoomPatch,
} from './deepseek-main-room-patch.js';

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'deepseek-main-room-patch-test-'));
  cleanups.push(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

const HOSTILE_PROMPT = [
  'You are the planner. Use {{model}} and {{unknown}} verbatim.',
  'Never run !!js process.exit() or `code`.',
  `Single 'quotes' and "double quotes" stay literal.`,
  '',
  'Indented line:',
  '  two spaces',
].join('\n');

interface PatchOperation {
  id?: string;
  config?: { personaPrefix?: string; text?: string };
  insert?: { id: string; name: string; config: { text: string } }[];
}

describe('writeDeepseekMainRoomPatch', () => {
  it('writes a patch that clears the sdk persona template and inserts the persona plugin row', async () => {
    const dshHome = await tempDir();
    const patch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-1',
      rolePrompt: 'You are the planner role.',
    });

    expect(patch.sessionDir.startsWith(join(dshHome, 'main-room'))).toBe(true);
    const patchText = await fs.readFile(patch.patchPath, 'utf8');
    const parsed = parse(patchText, { logLevel: 'silent' }) as PatchOperation[];

    expect(parsed).toEqual([
      { id: 'system-prompt', config: { personaPrefix: '' } },
      {
        insert: [
          {
            id: DEEPSEEK_MAIN_ROOM_PATCH_ID,
            name: pathToFileURL(patch.pluginPath).href,
            config: { text: 'You are the planner role.' },
          },
        ],
      },
    ]);
  });

  it('round-trips a role prompt with interpolation, a !!js expression, quotes, and newlines', async () => {
    const dshHome = await tempDir();
    const patch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-hostile',
      rolePrompt: HOSTILE_PROMPT,
    });

    const patchText = await fs.readFile(patch.patchPath, 'utf8');
    const parsed = parse(patchText, { logLevel: 'silent' }) as PatchOperation[];
    const row = parsed[1]?.insert?.[0];
    expect(row?.config.text).toBe(HOSTILE_PROMPT);
    expect(row?.config.text).toContain('{{model}}');
    expect(row?.config.text).toContain('{{unknown}}');
    expect(row?.config.text).toContain('!!js process.exit()');
  });

  it('writes the persona plugin source with an interpolate:false persona prefix section', async () => {
    const dshHome = await tempDir();
    const patch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-plugin',
      rolePrompt: 'role',
    });

    const pluginSource = await fs.readFile(patch.pluginPath, 'utf8');
    expect(pluginSource).toContain("export const name = 'chatroom-main-room-persona';");
    expect(pluginSource).toContain("export const inject = ['systemPrompt'];");
    expect(pluginSource).toContain("name: 'deployment:persona-prefix'");
    expect(pluginSource).toContain("getSectionOrder('DEPLOYMENT_PERSONA_PREFIX')");
    expect(pluginSource).toContain('interpolate: false');
    expect(pluginSource).toContain("typeof config?.text === 'string' ? config.text : ''");
  });

  it('uses owner-only file modes for the directory, plugin, and patch', async () => {
    const dshHome = await tempDir();
    const patch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-modes',
      rolePrompt: 'role',
    });

    expect((await fs.stat(join(dshHome, 'main-room'))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(patch.sessionDir)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(patch.pluginPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(patch.patchPath)).mode & 0o777).toBe(0o600);
  });

  it('creates a unique directory per write for the same session id', async () => {
    const dshHome = await tempDir();
    const first = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-same',
      rolePrompt: 'role',
    });
    const second = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-same',
      rolePrompt: 'role',
    });

    expect(first.sessionDir).not.toBe(second.sessionDir);
    const hash = createHash('sha256').update('session-same').digest('hex').slice(0, 32);
    expect(basename(first.sessionDir).startsWith(`${hash}-`)).toBe(true);
    expect(basename(second.sessionDir).startsWith(`${hash}-`)).toBe(true);
  });

  it('exposes the workspace-write main-room permission mode', () => {
    expect(DEEPSEEK_MAIN_ROOM_PERMISSION_MODE).toBe('workspace-write');
  });
});

describe('removeDeepseekMainRoomPatch', () => {
  it('removes the patch directory and ignores a missing path', async () => {
    const dshHome = await tempDir();
    const patch = await writeDeepseekMainRoomPatch({
      dshHome,
      sessionId: 'session-remove',
      rolePrompt: 'role',
    });

    await removeDeepseekMainRoomPatch(patch);
    await expect(fs.stat(patch.sessionDir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(removeDeepseekMainRoomPatch(patch)).resolves.toBeUndefined();
  });
});
