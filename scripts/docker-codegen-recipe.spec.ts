import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'bun:test';

const repoRoot = resolve(import.meta.dir, '..');

/** Matches the pinned self-hosted Convex backend image reference. */
const CONVEX_BACKEND_IMAGE_PATTERN = /ghcr\.io\/convex\/convex-backend@sha256:[0-9a-f]{64}/;

function readBackendImage(relativePath: string): string {
  const text = readFileSync(resolve(repoRoot, relativePath), 'utf8');
  const match = text.match(CONVEX_BACKEND_IMAGE_PATTERN);
  if (!match) {
    throw new Error(`${relativePath} does not pin a convex-backend image digest`);
  }
  return match[0];
}

describe('docker codegen recipe', () => {
  it('pins the same convex-backend image as the e2e workflow', () => {
    const e2eImage = readBackendImage('.github/workflows/e2e.yml');

    expect(readBackendImage('docker-compose.yml')).toBe(e2eImage);
    expect(readBackendImage('docker/codegen.Dockerfile')).toBe(e2eImage);
  });
});
