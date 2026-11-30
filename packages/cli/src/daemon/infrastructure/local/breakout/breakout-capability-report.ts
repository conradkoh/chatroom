/**
 * The machine's breakout capability report: Docker readiness plus which provider
 * credentials exist. The report carries `{ configured, kind }` only — the secret
 * never leaves the host.
 */

import type {
  BreakoutCapabilityReport,
  BreakoutProviderCredential,
} from '@workspace/backend/src/domain/entities/breakout-room.js';

import type { DockerCli } from './docker-cli.js';
import { detectDocker, toCapabilityDockerState } from './docker-detection.js';
import {
  readBreakoutCredentials,
  type BreakoutCredential,
  type BreakoutCredentials,
} from '../../../../infrastructure/breakout/breakout-credential-store.js';

function toCredentialStatus(
  credential: BreakoutCredential | undefined
): BreakoutProviderCredential {
  return credential ? { configured: true, kind: credential.kind } : { configured: false };
}

export async function buildBreakoutCapabilityReport(deps: {
  docker: DockerCli;
  convexUrl: string;
  readCredentials?: ((convexUrl: string) => Promise<BreakoutCredentials>) | undefined;
}): Promise<BreakoutCapabilityReport> {
  const read = deps.readCredentials ?? readBreakoutCredentials;
  const [detection, credentials] = await Promise.all([
    detectDocker(deps.docker),
    read(deps.convexUrl),
  ]);
  return {
    docker: toCapabilityDockerState(detection),
    claudeCredential: toCredentialStatus(credentials.anthropic),
    // Omitted when absent so reports written before the opencode provider stay valid.
    ...(credentials.opencode
      ? { opencodeCredential: toCredentialStatus(credentials.opencode) }
      : {}),
  };
}
