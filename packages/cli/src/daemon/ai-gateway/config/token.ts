import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname } from 'node:path';

export { GATEWAY_TOKEN_HEADER } from '../../infrastructure/local/harness/gateway-routing/constants.js';

const TOKEN_BYTES = 32;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Write a fresh per-start gateway token atomically (tmp + rename), mode 0600, directory 0700. */
// fallow-ignore-next-line code-duplication
export async function rotateAIGatewayToken(path: string): Promise<string> {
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

/** Constant-time comparison; a missing or empty presented token never matches. */
export function tokensEqual(presented: string | undefined, expected: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
