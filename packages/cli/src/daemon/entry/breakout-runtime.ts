/**
 * Lazy process-wide holders for the breakout runtime.
 *
 * The Docker port caches the resolved binary path, so every caller in the daemon shares one
 * instance. Created on first use.
 */

import { createDockerCli, type DockerCli } from '../infrastructure/local/breakout/docker-cli.js';

let dockerCli: DockerCli | null = null;

export function getDaemonDockerCli(): DockerCli {
  dockerCli ??= createDockerCli();
  return dockerCli;
}
