import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readContainerIdentity, isContainerMode } from './credential-file.js';
import { CONTAINER_ENV } from '../ephemeral/paths.js';

describe('container credential file', () => {
  let home: string;
  let credentialFile: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'container-identity-'));
    credentialFile = join(home, 'auth-token');
    await writeFile(credentialFile, 'crm_abc123\n', { mode: 0o600 });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('is not container mode without the credential file path', () => {
    expect(isContainerMode({})).toBe(false);
    expect(readContainerIdentity({})).toBeNull();
  });

  it('reads the credential from the file and the rest from the environment', () => {
    expect(
      readContainerIdentity({
        [CONTAINER_ENV.credentialFile]: credentialFile,
        [CONTAINER_ENV.image]: 'chatroom-ephemeral:1.0.0',
        [CONTAINER_ENV.createdAt]: '1765350000000',
        CHATROOM_CONVEX_URL: 'http://host.docker.internal:3210',
      })
    ).toEqual({
      credential: 'crm_abc123',
      machineId: hostname(),
      image: 'chatroom-ephemeral:1.0.0',
      createdAt: 1_765_350_000_000,
      convexUrl: 'http://host.docker.internal:3210',
    });
  });

  it('prefers an explicit machine id when the environment carries one', () => {
    const identity = readContainerIdentity({
      [CONTAINER_ENV.credentialFile]: credentialFile,
      CHATROOM_MACHINE_ID: 'abcdef123456',
      CHATROOM_CONVEX_URL: 'https://example.test',
    });
    expect(identity?.machineId).toBe('abcdef123456');
  });

  it('fails when the credential file is missing', () => {
    expect(() =>
      readContainerIdentity({
        [CONTAINER_ENV.credentialFile]: join(home, 'absent'),
        CHATROOM_CONVEX_URL: 'https://example.test',
      })
    ).toThrow(/Cannot read the machine credential file/);
  });

  it('fails when the credential file is empty', async () => {
    await writeFile(credentialFile, '\n');
    expect(() =>
      readContainerIdentity({
        [CONTAINER_ENV.credentialFile]: credentialFile,
        CHATROOM_CONVEX_URL: 'https://example.test',
      })
    ).toThrow(/empty/);
  });

  it('fails without a backend address', () => {
    expect(() => readContainerIdentity({ [CONTAINER_ENV.credentialFile]: credentialFile })).toThrow(
      /CHATROOM_CONVEX_URL/
    );
  });
});
