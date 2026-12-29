import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'bun:test';

const repoRoot = resolve(import.meta.dir, '..');

/** Matches the pinned self-hosted Convex backend image reference. */
const CONVEX_BACKEND_IMAGE_PATTERN = /ghcr\.io\/convex\/convex-backend@sha256:[0-9a-f]{64}/;

function readText(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), 'utf8');
}

function readBackendImage(relativePath: string): string {
  const text = readText(relativePath);
  const match = text.match(CONVEX_BACKEND_IMAGE_PATTERN);
  if (!match) {
    throw new Error(`${relativePath} does not pin a convex-backend image digest`);
  }
  return match[0];
}

function indexOfOrThrow(text: string, needle: string): number {
  const index = text.indexOf(needle);
  if (index === -1) {
    throw new Error(`Missing "${needle}"`);
  }
  return index;
}

describe('docker codegen recipe', () => {
  it('pins the same convex-backend image as the e2e workflow', () => {
    const e2eImage = readBackendImage('.github/workflows/e2e.yml');

    expect(readBackendImage('docker-compose.yml')).toBe(e2eImage);
    expect(readBackendImage('docker/codegen.Dockerfile')).toBe(e2eImage);
  });

  it('installs dependencies before copying source so source edits reuse the install layer', () => {
    const dockerfile = readText('docker/codegen.Dockerfile');
    const install = indexOfOrThrow(dockerfile, 'RUN pnpm install');
    const manifests = indexOfOrThrow(dockerfile, 'COPY package.json');
    const servicesBackend = indexOfOrThrow(dockerfile, 'COPY services/backend ./services/backend');
    const scripts = indexOfOrThrow(dockerfile, 'COPY scripts ./scripts');
    const packagesShared = indexOfOrThrow(dockerfile, 'COPY packages/shared ./packages/shared');

    expect(install).toBeGreaterThan(manifests);
    expect(install).toBeLessThan(servicesBackend);
    expect(install).toBeLessThan(scripts);
    expect(install).toBeLessThan(packagesShared);
    expect(dockerfile).not.toContain('COPY . .');
  });

  it('uses the per-checkout image tag and marks the in-container flag', () => {
    const compose = readText('docker-compose.yml');

    expect(compose).toContain('${CONVEX_CODEGEN_IMAGE:-next-convex-codegen:local}');
    expect(compose).toContain("CONVEX_CODEGEN_IN_CONTAINER: '1'");
    expect(compose).toContain('start_period: 5s');
    expect(compose).toContain('retries: 15');
    expect(compose).not.toContain('container_name');
  });

  it('excludes generated bindings and local Convex state from the build context', () => {
    const dockerignore = readText('.dockerignore');

    expect(dockerignore).toContain('services/backend/convex/_generated');
    expect(dockerignore).toContain('**/.convex');
  });

  it('runs the CI staleness gate in strict mode', () => {
    const ci = readText('.github/workflows/ci.yml');

    expect(ci).toContain('bun scripts/convex-codegen.ts --strict');
  });
});
