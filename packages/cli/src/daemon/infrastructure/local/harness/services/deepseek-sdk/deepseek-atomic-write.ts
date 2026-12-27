// fallow-ignore-file unused-file
/**
 * Atomic owner-only file writes for DeepSeek Harness files under `DSH_HOME`.
 *
 * A write goes to a unique temp file in the target directory, renames over the
 * target, and sets the file mode. A failure removes the temp file before the
 * error propagates, so a reader sees either the old file or the new file.
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';

/** Write `contents` to `path` atomically, then set `mode`. */
// fallow-ignore-next-line unused-export
export async function writeFileAtomic(path: string, contents: string, mode: number): Promise<void> {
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
