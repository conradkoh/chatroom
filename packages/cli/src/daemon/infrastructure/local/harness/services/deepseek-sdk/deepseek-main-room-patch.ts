// fallow-ignore-file unused-file
/**
 * DeepSeek Harness main-room persona patch.
 *
 * The pinned `dsh 0.3.0-rc.4` runtime has no system-prompt parameter. The role
 * prompt applies through the `sdk` profile patch layer at child start: one
 * `system-prompt` row patch clears the sdk default `personaPrefix` template and
 * one inserted plugin row registers an `interpolate: false` section named
 * `deployment:persona-prefix`. The role prompt stays a YAML string value, never
 * a `!!js` expression. Each patch owns one unique session directory under
 * `$DSH_HOME/main-room` and removes it on cleanup.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Document } from 'yaml';

export const DEEPSEEK_MAIN_ROOM_PERMISSION_MODE = 'workspace-write';
export const DEEPSEEK_MAIN_ROOM_PATCH_ID = 'chatroom-main-room-persona';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAIN_ROOM_DIR = 'main-room';
const PLUGIN_FILE_NAME = 'persona-section.mjs';
const PATCH_FILE_NAME = 'deepseek-main-room.patch.yml';

const PERSONA_PLUGIN_SOURCE = `export const name = 'chatroom-main-room-persona';
export const inject = ['systemPrompt'];
export function apply(ctx, config) {
  ctx.systemPrompt.section({
    name: 'deployment:persona-prefix',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text: typeof config?.text === 'string' ? config.text : '',
    interpolate: false,
  });
}
`;

export interface DeepseekMainRoomPatch {
  readonly sessionDir: string;
  readonly patchPath: string;
  readonly pluginPath: string;
}

async function writeFileAtomic(path: string, contents: string, mode: number): Promise<void> {
  const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(temp, contents, { mode });
    await fs.rename(temp, path);
    // writeFile's mode only applies on create; tighten an existing file too.
    await fs.chmod(path, mode);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function buildPatchText(pluginPath: string, rolePrompt: string): string {
  const doc = new Document([
    { id: 'system-prompt', config: { personaPrefix: '' } },
    {
      insert: [
        {
          id: DEEPSEEK_MAIN_ROOM_PATCH_ID,
          name: pathToFileURL(pluginPath).href,
          config: { text: rolePrompt },
        },
      ],
    },
  ]);
  return doc.toString({ lineWidth: 0, singleQuote: true });
}

/**
 * Write one main-room persona plugin and its profile patch layer. A failure
 * removes the created session directory before it propagates.
 */
export async function writeDeepseekMainRoomPatch(input: {
  dshHome: string;
  sessionId: string;
  rolePrompt: string;
}): Promise<DeepseekMainRoomPatch> {
  const mainRoomDir = join(input.dshHome, MAIN_ROOM_DIR);
  const sessionHash = createHash('sha256').update(input.sessionId).digest('hex').slice(0, 32);
  const sessionDir = join(mainRoomDir, `${sessionHash}-${randomUUID()}`);
  const pluginPath = join(sessionDir, PLUGIN_FILE_NAME);
  const patchPath = join(sessionDir, PATCH_FILE_NAME);

  await fs.mkdir(mainRoomDir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(mainRoomDir, DIR_MODE);
  await fs.mkdir(sessionDir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(sessionDir, DIR_MODE);

  try {
    await writeFileAtomic(pluginPath, PERSONA_PLUGIN_SOURCE, FILE_MODE);
    await writeFileAtomic(patchPath, buildPatchText(pluginPath, input.rolePrompt), FILE_MODE);
  } catch (error) {
    await fs.rm(sessionDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return { sessionDir, patchPath, pluginPath };
}

/** Remove one main-room patch directory. A missing directory is ignored. */
export async function removeDeepseekMainRoomPatch(
  patch: Pick<DeepseekMainRoomPatch, 'sessionDir'>
): Promise<void> {
  await fs.rm(patch.sessionDir, { recursive: true, force: true });
}
