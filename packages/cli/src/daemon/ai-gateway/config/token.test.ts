import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { aiGatewayTokenPath } from './paths.js';
import { rotateAIGatewayToken, tokensEqual } from './token.js';

const MACHINE = 'machine-1';

let home: string;

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'ai-gateway-token-test-'));
});

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
});

describe('rotateAIGatewayToken', () => {
  it('writes a fresh 0600 token and tightens an existing 0755 directory and 0644 file', async () => {
    const tokenPath = aiGatewayTokenPath(MACHINE, home);
    const machineDir = dirname(tokenPath);
    await fs.mkdir(machineDir, { recursive: true, mode: 0o755 });
    await fs.chmod(machineDir, 0o755);
    await fs.writeFile(tokenPath, 'stale-token-value', { mode: 0o644 });
    await fs.chmod(tokenPath, 0o644);
    expect((await fs.stat(machineDir)).mode & 0o777).toBe(0o755);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o644);

    const first = await rotateAIGatewayToken(tokenPath);

    expect(first.length).toBe(43);
    expect((await fs.readFile(tokenPath, 'utf8')).trim()).toBe(first);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(machineDir)).mode & 0o777).toBe(0o700);

    const second = await rotateAIGatewayToken(tokenPath);

    expect(second.length).toBe(43);
    expect(second).not.toBe(first);
    expect((await fs.readFile(tokenPath, 'utf8')).trim()).toBe(second);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(machineDir)).mode & 0o777).toBe(0o700);
  });

  it('creates the machine directory at 0700 when it is missing', async () => {
    const tokenPath = aiGatewayTokenPath(MACHINE, home);

    const token = await rotateAIGatewayToken(tokenPath);

    expect(token.length).toBe(43);
    expect((await fs.stat(dirname(tokenPath))).mode & 0o777).toBe(0o700);
    expect((await fs.stat(tokenPath)).mode & 0o777).toBe(0o600);
  });
});

describe('tokensEqual', () => {
  it('rejects a missing or empty presented token', () => {
    expect(tokensEqual(undefined, 'abc')).toBe(false);
    expect(tokensEqual('', 'abc')).toBe(false);
  });

  it('rejects a different value or a different length', () => {
    expect(tokensEqual('abd', 'abc')).toBe(false);
    expect(tokensEqual('abcd', 'abc')).toBe(false);
    expect(tokensEqual('abc', 'abcd')).toBe(false);
  });

  it('accepts the same value', () => {
    expect(tokensEqual('abc', 'abc')).toBe(true);
  });
});
