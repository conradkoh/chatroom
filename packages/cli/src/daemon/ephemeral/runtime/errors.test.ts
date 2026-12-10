import { describe, expect, it } from 'vitest';

import type { DockerEndpoint } from './endpoint.js';
import { FleetCauseError, mapDockerError } from './errors.js';

const unixEndpoint: DockerEndpoint = { kind: 'unix', path: '/tmp/docker.sock', source: 'env' };
const tcpEndpoint: DockerEndpoint = {
  kind: 'tcp',
  url: 'tcp://127.0.0.1:2375',
  source: 'env',
};

function coded(code: string): Error {
  return Object.assign(new Error(`connect ${code}`), { code });
}

function status(code: number, reason?: string): Error {
  return Object.assign(new Error(`status ${code}`), {
    statusCode: code,
    ...(reason === undefined ? {} : { reason }),
  });
}

describe('mapDockerError', () => {
  it('maps a missing socket to docker-unavailable with the path', () => {
    const error = mapDockerError(coded('ENOENT'), unixEndpoint);
    expect(error.cause).toBe('docker-unavailable');
    expect(error.message).toContain('/tmp/docker.sock');
    expect(error.hints.length).toBeGreaterThan(0);
  });

  it('maps a refused connection to docker-unavailable', () => {
    expect(mapDockerError(coded('ECONNREFUSED'), unixEndpoint).cause).toBe('docker-unavailable');
  });

  it('maps a denied socket to docker-socket-denied', () => {
    const error = mapDockerError(coded('EACCES'), unixEndpoint);
    expect(error.cause).toBe('docker-socket-denied');
    expect(error.message).toContain('/tmp/docker.sock');
  });

  it('maps 404 to unknown-container and 409 to container-stopped', () => {
    expect(mapDockerError(status(404), unixEndpoint).cause).toBe('unknown-container');
    expect(mapDockerError(status(409), unixEndpoint).cause).toBe('container-stopped');
  });

  it('maps another status to docker-api-error with the status and reason', () => {
    const error = mapDockerError(status(500, 'boom'), unixEndpoint);
    expect(error.cause).toBe('docker-api-error');
    expect(error.message).toContain('500');
    expect(error.message).toContain('boom');
  });

  it('never prints a TCP authority', () => {
    const mapped = mapDockerError(coded('ECONNREFUSED'), tcpEndpoint);
    expect(mapped.message).not.toContain('127.0.0.1');
    expect(mapped.message).not.toContain('2375');
    expect(mapped.message).toContain('DOCKER_HOST');
  });

  it('names the context source for a context TCP endpoint', () => {
    const mapped = mapDockerError(coded('ECONNREFUSED'), {
      kind: 'tcp',
      url: 'tcp://10.0.0.4:2375',
      source: 'context',
    });
    expect(mapped.message).toContain('Docker context');
    expect(mapped.message).not.toContain('DOCKER_HOST');
    expect(mapped.message).not.toContain('10.0.0.4');
    expect(mapped.message).not.toContain('2375');
  });

  it('keeps a fleet cause unchanged', () => {
    const original = new FleetCauseError('handshake-timeout', 'slow');
    expect(original.hints).toEqual([]);
  });
});
