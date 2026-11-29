import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  localWebTokenPath,
  readLocalWebTokenSync,
  rotateLocalWebToken,
  tokensEqual,
} from './local-web-token.js';

const MACHINE = 'machine-1';

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'local-web-token-test-'));
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('rotateLocalWebToken', () => {
  it('writes the token at 0600 inside a 0700 directory', async () => {
    const token = await rotateLocalWebToken(MACHINE, home);

    const path = localWebTokenPath(MACHINE, home);
    expect(path).toBe(join(home, '.chatroom', 'daemon', MACHINE, 'local-web.token'));
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(join(home, '.chatroom', 'daemon', MACHINE))).mode & 0o777).toBe(0o700);
    expect((await fs.readFile(path, 'utf8')).trim()).toBe(token);
    expect(readLocalWebTokenSync(MACHINE, home)).toBe(token);
  });

  it('rotates to a different value on every call', async () => {
    const first = await rotateLocalWebToken(MACHINE, home);
    const second = await rotateLocalWebToken(MACHINE, home);

    expect(second).not.toBe(first);
    expect(readLocalWebTokenSync(MACHINE, home)).toBe(second);
  });

  it('rewrites an existing file and keeps it at 0600', async () => {
    const path = localWebTokenPath(MACHINE, home);
    await rotateLocalWebToken(MACHINE, home);
    await fs.chmod(path, 0o644);

    await rotateLocalWebToken(MACHINE, home);

    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
  });
});

describe('readLocalWebTokenSync', () => {
  it('returns null when the file is missing', () => {
    expect(readLocalWebTokenSync('unknown-machine', home)).toBeNull();
  });
});

describe('tokensEqual', () => {
  it('rejects a missing or empty token', () => {
    expect(tokensEqual(undefined, 'abc')).toBe(false);
    expect(tokensEqual('', 'abc')).toBe(false);
  });

  it('rejects a different value or a different length', () => {
    expect(tokensEqual('abd', 'abc')).toBe(false);
    expect(tokensEqual('abcd', 'abc')).toBe(false);
  });

  it('accepts the same value', () => {
    expect(tokensEqual('abc', 'abc')).toBe(true);
  });
});
