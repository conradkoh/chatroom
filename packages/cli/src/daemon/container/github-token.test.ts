import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applyContainerGitHubToken } from './github-token.js';
import { CONTAINER_ENV } from '../ephemeral/paths.js';

const UNSETTLED = { timeoutMs: 0 };

describe('container GitHub token', () => {
  let home: string;
  let tokenFile: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'container-github-'));
    tokenFile = join(home, 'github-token');
    await writeFile(tokenFile, 'ghp_container-token\n', { mode: 0o600 });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('treats an absent path as no token without a warning', async () => {
    const env: NodeJS.ProcessEnv = {};
    const warnings: string[] = [];
    const infos: string[] = [];

    expect(
      await applyContainerGitHubToken({
        env,
        warn: (message) => warnings.push(message),
        info: (message) => infos.push(message),
      })
    ).toBe(false);
    expect(warnings).toEqual([]);
    expect(infos).toEqual([]);
    expect(env).toEqual({});
  });

  it('exposes the token to the daemon and its descendants', async () => {
    const env: NodeJS.ProcessEnv = { [CONTAINER_ENV.githubTokenFile]: tokenFile };
    const warnings: string[] = [];
    const infos: string[] = [];

    expect(
      await applyContainerGitHubToken({
        env,
        warn: (message) => warnings.push(message),
        info: (message) => infos.push(message),
      })
    ).toBe(true);
    expect(env['GH_TOKEN']).toBe('ghp_container-token');
    expect(env['GITHUB_TOKEN']).toBe('ghp_container-token');
    expect(warnings).toEqual([]);
    expect(infos).toEqual([
      'GitHub token loaded. Child processes inherit GH_TOKEN and GITHUB_TOKEN.',
    ]);
    expect(infos.join(' ')).not.toContain('ghp_');
  });

  it('warns once without a value when the file is unreadable', async () => {
    const env: NodeJS.ProcessEnv = {
      [CONTAINER_ENV.githubTokenFile]: join(home, 'absent'),
    };
    const warnings: string[] = [];

    expect(
      await applyContainerGitHubToken({
        env,
        warn: (message) => warnings.push(message),
        retry: UNSETTLED,
      })
    ).toBe(false);
    expect(warnings).toEqual([
      'The GitHub token file is unreadable. The machine runs without a GitHub token.',
    ]);
    expect(warnings.join(' ')).not.toContain('ghp_');
    expect(env['GH_TOKEN']).toBeUndefined();
    expect(env['GITHUB_TOKEN']).toBeUndefined();
  });

  it('warns once without a value when the file is empty', async () => {
    await writeFile(tokenFile, '\n');
    const env: NodeJS.ProcessEnv = { [CONTAINER_ENV.githubTokenFile]: tokenFile };
    const warnings: string[] = [];

    expect(
      await applyContainerGitHubToken({
        env,
        warn: (message) => warnings.push(message),
        retry: UNSETTLED,
      })
    ).toBe(false);
    expect(warnings).toEqual([
      'The GitHub token file is empty. The machine runs without a GitHub token.',
    ]);
  });

  it('waits for the mount to settle before it reads the token', async () => {
    await writeFile(tokenFile, '');
    const env: NodeJS.ProcessEnv = { [CONTAINER_ENV.githubTokenFile]: tokenFile };
    const warnings: string[] = [];

    setTimeout(() => {
      void writeFile(tokenFile, 'ghp_settled-token\n');
    }, 20);
    const applied = await applyContainerGitHubToken({
      env,
      warn: (message) => warnings.push(message),
      retry: { timeoutMs: 500, intervalMs: 5 },
    });

    expect(applied).toBe(true);
    expect(env['GH_TOKEN']).toBe('ghp_settled-token');
    expect(warnings).toEqual([]);
  });

  it('warns once the mount stays empty past the deadline', async () => {
    await writeFile(tokenFile, '');
    const env: NodeJS.ProcessEnv = { [CONTAINER_ENV.githubTokenFile]: tokenFile };
    const warnings: string[] = [];

    expect(
      await applyContainerGitHubToken({
        env,
        warn: (message) => warnings.push(message),
        retry: { timeoutMs: 20, intervalMs: 5 },
      })
    ).toBe(false);
    expect(warnings).toEqual([
      'The GitHub token file is empty. The machine runs without a GitHub token.',
    ]);
  });
});
