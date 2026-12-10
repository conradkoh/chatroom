/**
 * Docker endpoint resolution.
 *
 * `dockerode` reads `DOCKER_HOST` and, when unset, a fixed default socket.
 * The `docker` CLI instead reads the active Docker context. This resolver
 * follows the CLI order so Docker Desktop, OrbStack and Colima hosts work
 * without `DOCKER_HOST`:
 *
 * 1. `DOCKER_HOST`
 * 2. `DOCKER_CONTEXT`, else `~/.docker/config.json` `.currentContext`, else
 *    `default`; a named context reads
 *    `~/.docker/contexts/meta/<sha256(name)>/meta.json .Endpoints.docker.Host`
 * 3. macOS: `~/.docker/run/docker.sock` when it exists, else
 *    `/var/run/docker.sock`; Linux: `/var/run/docker.sock`
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { FleetCauseError } from './errors.js';

/** Where the endpoint string came from, so error text can name the right source. */
export type DockerEndpointSource = 'env' | 'context' | 'default';

export type DockerEndpoint =
  | { kind: 'unix'; path: string; source: DockerEndpointSource }
  | { kind: 'tcp'; url: string; source: DockerEndpointSource };

const SUPPORTED_SCHEMES = 'unix://, tcp://, http:// or https://';

function unsupportedScheme(scheme: string): FleetCauseError {
  return new FleetCauseError(
    'docker-unavailable',
    `The Docker endpoint scheme is not supported: ${scheme}.`,
    [`Set DOCKER_HOST to ${SUPPORTED_SCHEMES}, or unset it.`]
  );
}

/** Parse a Docker endpoint string such as `unix:///path` or `tcp://host:port`. */
// fallow-ignore-next-line complexity, unused-export
export function parseDockerHost(
  value: string,
  source: DockerEndpointSource = 'env'
): DockerEndpoint {
  const trimmed = value.trim();
  if (trimmed.startsWith('unix://')) {
    return { kind: 'unix', path: trimmed.slice('unix://'.length), source };
  }
  if (/^(tcp|http|https):\/\//.test(trimmed)) {
    return { kind: 'tcp', url: trimmed, source };
  }
  // A scheme-shaped value is external input. Reject it here, before the adapter
  // can send a request over an unintended transport.
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed);
  if (scheme !== null) throw unsupportedScheme(scheme[1] ?? 'unknown');
  return { kind: 'unix', path: trimmed, source };
}

// fallow-ignore-next-line complexity
function readCurrentContext(homeDir: string): string | null {
  try {
    const parsed = JSON.parse(
      readFileSync(join(homeDir, '.docker', 'config.json'), 'utf8')
    ) as unknown;
    if (typeof parsed !== 'object' || parsed === null || !('currentContext' in parsed)) return null;
    const context = (parsed as { currentContext: unknown }).currentContext;
    return typeof context === 'string' && context.length > 0 ? context : null;
  } catch {
    return null;
  }
}

// fallow-ignore-next-line complexity
function readContextHost(context: string, homeDir: string): string | null {
  const digest = createHash('sha256').update(context).digest('hex');
  const metaPath = join(homeDir, '.docker', 'contexts', 'meta', digest, 'meta.json');
  try {
    const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as unknown;
    const host = (parsed as { Endpoints?: { docker?: { Host?: unknown } } } | null)?.Endpoints
      ?.docker?.Host;
    return typeof host === 'string' && host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

/** Resolve the Docker endpoint in the same order as the `docker` CLI. */
// fallow-ignore-next-line complexity
export function resolveDockerEndpoint(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir()
): DockerEndpoint {
  const fromEnv = env['DOCKER_HOST']?.trim();
  if (fromEnv) return parseDockerHost(fromEnv, 'env');

  const fromContextName = env['DOCKER_CONTEXT']?.trim();
  const context = fromContextName || readCurrentContext(homeDir) || 'default';
  if (context !== 'default') {
    const host = readContextHost(context, homeDir);
    if (host !== null) return parseDockerHost(host, 'context');
  }

  if (process.platform === 'darwin') {
    const desktopSocket = join(homeDir, '.docker', 'run', 'docker.sock');
    if (existsSync(desktopSocket)) return { kind: 'unix', path: desktopSocket, source: 'default' };
  }
  return { kind: 'unix', path: '/var/run/docker.sock', source: 'default' };
}
