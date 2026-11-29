/**
 * The machine's breakout capability report: Docker readiness plus whether a Claude credential exists.
 * The report carries `{configured, kind}` only — the secret never leaves the host.
 */

import type { BreakoutCapabilityReport } from '@workspace/backend/src/domain/entities/breakout-room.js';

import type { DockerCli } from './docker-cli.js';
import { detectDocker, toCapabilityDockerState } from './docker-detection.js';
import {
  readBreakoutCredential,
  type BreakoutCredential,
} from '../../../../infrastructure/breakout/claude-credential-store.js';

export async function buildBreakoutCapabilityReport(deps: {
  docker: DockerCli;
  convexUrl: string;
  readCredential?: ((convexUrl: string) => Promise<BreakoutCredential | null>) | undefined;
}): Promise<BreakoutCapabilityReport> {
  const readCredential = deps.readCredential ?? readBreakoutCredential;
  const [detection, credential] = await Promise.all([
    detectDocker(deps.docker),
    readCredential(deps.convexUrl),
  ]);
  return {
    docker: toCapabilityDockerState(detection),
    claudeCredential: credential
      ? { configured: true, kind: credential.kind }
      : { configured: false },
  };
}
