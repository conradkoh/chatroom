import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createToolResolver } from './tool-resolver';

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-tool-resolver-'));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(dir: string, name: string): string {
  const file = join(dir, name);
  writeFileSync(file, '#!/bin/sh\nexit 0\n');
  chmodSync(file, 0o755);
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('createToolResolver', () => {
  it('resolves node, npm and chatroom from the login-shell PATH and caches the shell lookup', async () => {
    const dir = tempDir();
    const node = writeExecutable(dir, 'node');
    const npm = writeExecutable(dir, 'npm');
    const chatroom = writeExecutable(dir, 'chatroom');
    const loginShellPath = vi.fn(async () => dir);
    const resolver = createToolResolver({
      platform: 'darwin',
      env: { PATH: '' },
      loginShellPath,
    });

    const tools = await resolver.resolve();

    expect(tools).toEqual({ node, npm, chatroom, pathEnv: dir });
    await resolver.resolve();
    expect(loginShellPath).toHaveBeenCalledTimes(1);
  });

  it('skips a non-executable file on POSIX', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'chatroom'), 'not executable');
    const resolver = createToolResolver({
      platform: 'darwin',
      env: { PATH: dir },
      loginShellPath: async () => dir,
    });

    const tools = await resolver.resolve();

    expect(tools.chatroom).toBeNull();
  });

  it('finds a tool installed after an earlier resolve without rerunning the shell', async () => {
    const dir = tempDir();
    const loginShellPath = vi.fn(async () => dir);
    const resolver = createToolResolver({
      platform: 'darwin',
      env: { PATH: dir },
      loginShellPath,
    });

    expect((await resolver.resolve()).chatroom).toBeNull();
    const chatroom = writeExecutable(dir, 'chatroom');
    expect((await resolver.resolve()).chatroom).toBe(chatroom);
    expect(loginShellPath).toHaveBeenCalledTimes(1);
  });

  it('appends the POSIX fallback directories when the login shell does not answer', async () => {
    const dir = tempDir();
    const resolver = createToolResolver({
      platform: 'darwin',
      env: { PATH: dir },
      loginShellPath: async () => null,
    });

    const tools = await resolver.resolve();

    expect(tools.pathEnv.split(':')[0]).toBe(dir);
    expect(tools.pathEnv.split(':')).toContain('/usr/local/bin');
    expect(tools.pathEnv.split(':')).toContain('/opt/homebrew/bin');
  });

  it('resolves a .cmd shim on Windows', async () => {
    const dir = tempDir();
    const shim = join(dir, 'chatroom.cmd');
    writeFileSync(shim, '@echo off\r\n');
    const resolver = createToolResolver({
      platform: 'win32',
      env: { PATH: dir },
      loginShellPath: async () => null,
    });

    const tools = await resolver.resolve();

    expect(tools.chatroom).toBe(shim);
  });
});
