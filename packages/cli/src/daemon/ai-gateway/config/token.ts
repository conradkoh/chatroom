import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

import { tokensEqual } from '../../local-web/server/local-web-token.js';

export { tokensEqual };

const TOKEN_BYTES = 32;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Write a fresh per-start gateway token atomically (tmp + rename), mode 0600, directory 0700. */
export async function rotateAiGatewayToken(path: string): Promise<string> {
  const dir = dirname(path);
  await fs.mkdir(dir, { recursive: true, mode: DIR_MODE });
  await fs.chmod(dir, DIR_MODE);
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const temp = `${path}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    await fs.writeFile(temp, token, { mode: FILE_MODE });
    await fs.rename(temp, path);
    // writeFile's mode only applies on create; tighten an existing file too.
    await fs.chmod(path, FILE_MODE);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  return token;
}
