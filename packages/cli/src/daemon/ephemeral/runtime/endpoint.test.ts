import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseDockerHost, resolveDockerEndpoint } from './endpoint.js';

describe('parseDockerHost', () => {
  it('parses unix, tcp and plain paths', () => {
    expect(parseDockerHost('unix:///var/run/docker.sock')).toEqual({
      kind: 'unix',
      path: '/var/run/docker.sock',
    });
    expect(parseDockerHost('tcp://127.0.0.1:2375')).toEqual({
      kind: 'tcp',
      url: 'tcp://127.0.0.1:2375',
    });
    expect(parseDockerHost('/custom/docker.sock')).toEqual({
      kind: 'unix',
      path: '/custom/docker.sock',
    });
  });
});

describe('resolveDockerEndpoint', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-endpoint-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('prefers DOCKER_HOST', () => {
    expect(resolveDockerEndpoint({ DOCKER_HOST: 'unix:///custom/docker.sock' }, home)).toEqual({
      kind: 'unix',
      path: '/custom/docker.sock',
    });
  });

  it('reads a named context from the Docker config when DOCKER_HOST is unset', async () => {
    await mkdir(
      join(
        home,
        '.docker',
        'contexts',
        'meta',
        createHash('sha256').update('orbstack').digest('hex')
      ),
      {
        recursive: true,
      }
    );
    await writeFile(
      join(home, '.docker', 'config.json'),
      JSON.stringify({ currentContext: 'orbstack' })
    );
    await writeFile(
      join(
        home,
        '.docker',
        'contexts',
        'meta',
        createHash('sha256').update('orbstack').digest('hex'),
        'meta.json'
      ),
      JSON.stringify({
        Endpoints: { docker: { Host: 'unix:///Users/me/.orbstack/run/docker.sock' } },
      })
    );
    expect(resolveDockerEndpoint({}, home)).toEqual({
      kind: 'unix',
      path: '/Users/me/.orbstack/run/docker.sock',
    });
  });

  it('lets DOCKER_CONTEXT override the config file', async () => {
    const digest = createHash('sha256').update('colima').digest('hex');
    await mkdir(join(home, '.docker', 'contexts', 'meta', digest), { recursive: true });
    await writeFile(
      join(home, '.docker', 'config.json'),
      JSON.stringify({ currentContext: 'desktop' })
    );
    await writeFile(
      join(home, '.docker', 'contexts', 'meta', digest, 'meta.json'),
      JSON.stringify({ Endpoints: { docker: { Host: 'unix:///colima.sock' } } })
    );
    expect(resolveDockerEndpoint({ DOCKER_CONTEXT: 'colima' }, home)).toEqual({
      kind: 'unix',
      path: '/colima.sock',
    });
  });

  it('falls back to the platform default socket', () => {
    const endpoint = resolveDockerEndpoint({}, home);
    expect(endpoint.kind).toBe('unix');
  });
});
