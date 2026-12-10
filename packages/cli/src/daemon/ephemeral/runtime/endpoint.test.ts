import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseDockerHost, resolveDockerEndpoint } from './endpoint.js';
import type { FleetCauseError } from './errors.js';

describe('parseDockerHost', () => {
  it('parses unix, tcp and plain paths', () => {
    expect(parseDockerHost('unix:///var/run/docker.sock')).toEqual({
      kind: 'unix',
      path: '/var/run/docker.sock',
      source: 'env',
    });
    expect(parseDockerHost('tcp://127.0.0.1:2375')).toEqual({
      kind: 'tcp',
      url: 'tcp://127.0.0.1:2375',
      source: 'env',
    });
    expect(parseDockerHost('/custom/docker.sock')).toEqual({
      kind: 'unix',
      path: '/custom/docker.sock',
      source: 'env',
    });
  });

  it('accepts the http and https schemes', () => {
    expect(parseDockerHost('http://127.0.0.1:2375')).toEqual({
      kind: 'tcp',
      url: 'http://127.0.0.1:2375',
      source: 'env',
    });
    expect(parseDockerHost('https://docker.example.com')).toEqual({
      kind: 'tcp',
      url: 'https://docker.example.com',
      source: 'env',
    });
  });

  it('rejects the ssh scheme with a named cause and the supported forms', () => {
    let failure: FleetCauseError | undefined;
    try {
      parseDockerHost('ssh://user@example.com');
    } catch (error) {
      failure = error as FleetCauseError;
    }
    expect(failure?.cause).toBe('docker-unavailable');
    expect(failure?.message).toContain('ssh');
    expect(failure?.hints.join(' ')).toContain('tcp://');
  });

  it('rejects the npipe scheme with a named cause', () => {
    let failure: FleetCauseError | undefined;
    try {
      parseDockerHost('npipe:////./pipe/docker_engine');
    } catch (error) {
      failure = error as FleetCauseError;
    }
    expect(failure?.cause).toBe('docker-unavailable');
    expect(failure?.message).toContain('npipe');
    expect(failure?.hints.join(' ')).toContain('unix://');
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
      source: 'env',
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
      source: 'context',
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
      source: 'context',
    });
  });

  it('falls back to the platform default socket', () => {
    const endpoint = resolveDockerEndpoint({}, home);
    expect(endpoint.kind).toBe('unix');
    expect(endpoint.source).toBe('default');
  });
});
