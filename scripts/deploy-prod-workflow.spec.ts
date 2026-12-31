import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

// Adapted from upstream PR #163 for downstream. There the frontend jobs stay
// commented out, so that spec pinned the commented wiring. Here the jobs are
// live and scripts/workflow-needs.spec.ts pins the active wiring (needs, the
// `if` condition, and the absence of a `--output` override together with the
// apps/webapp/.vercel/output tar token)
// more strongly, so repeating those checks here would only duplicate it.
// What workflow-needs.spec.ts does not cover is the README deployment guide,
// so this spec keeps only that part, adapted to the enabled Actions path and
// the separate `migrate` job.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('README deployment guide', () => {
  it('states the backend-before-frontend ordering and the failure behaviour', () => {
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8').replace(/\s+/g, ' ');
    expect(readme).toContain(
      '`deploy_frontend` promotes that prebuilt output to Vercel production only after ' +
        '`deploy_backend` succeeds'
    );
    expect(readme).toContain('the separate `migrate` job succeeds');
    expect(readme).toContain('A failed backend deploy blocks the frontend deploy');
    expect(readme).toContain('a failed migration also blocks it');
  });
});
