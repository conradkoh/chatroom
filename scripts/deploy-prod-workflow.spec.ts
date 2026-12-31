import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

// The frontend jobs in deploy-prod.yml stay commented out in this template, so
// no CI syntax or needs check ever executes them. These tests pin the wiring
// that a downstream project inherits when the reader uncomments the block:
// the prebuilt output path the build writes, the path the package step tars,
// the upload archive flag, and the backend-before-frontend deploy ordering in
// the deployment guide.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflowText = readFileSync(join(repoRoot, '.github/workflows/deploy-prod.yml'), 'utf8');
const workflowLines = workflowText.split('\n');

function stripCommentPrefix(line: string): string {
  return line.replace(/^\s*#\s?/, '');
}

/** Tokens of the run command that starts on the line containing `marker`. */
function runTokens(marker: string, lineCount: number): string[] {
  const start = workflowLines.findIndex((line) => stripCommentPrefix(line).includes(marker));
  expect(start).not.toBe(-1);
  return workflowLines
    .slice(start, start + lineCount)
    .flatMap((line) => stripCommentPrefix(line).split(/\s+/))
    .filter((token) => token.length > 0 && token !== '#');
}

describe('commented Vercel frontend jobs in deploy-prod.yml', () => {
  it('keeps build_frontend and deploy_frontend commented out', () => {
    const jobs = ['build_frontend', 'deploy_frontend'];
    for (const job of jobs) {
      expect(workflowLines.some((line) => /^\s*#\s?/.test(line) && line.includes(`${job}:`))).toBe(
        true
      );
      expect(workflowLines.some((line) => new RegExp(`^  ${job}:`).test(line))).toBe(false);
    }
  });

  it('builds prebuilt output at the CLI default, with no --output override', () => {
    const tokens = runTokens('vercel build --prod', 2);
    expect(tokens).toContain('vercel');
    // Either form of the override sends output to the repository root, where
    // `vercel deploy --prebuilt` never looks (project root is apps/webapp).
    expect(tokens.some((token) => token.startsWith('--output'))).toBe(false);
  });

  it('packages the output from the apps/webapp project directory', () => {
    const tokens = runTokens('tar --exclude', 2);
    expect(tokens).toContain('apps/webapp/.vercel/output');
    expect(tokens).not.toContain('.vercel/output');
  });

  it('uploads the deploy as one tgz archive to stay under the upload request cap', () => {
    const tokens = runTokens('pnpm exec vercel deploy', 2);
    expect(tokens).toContain('--archive=tgz');
  });

  it('waits for deploy_backend before deploying the frontend', () => {
    // The workflow input above the jobs carries the same name, so require the
    // job-level `needs:` line to follow the job key.
    const start = workflowLines.findIndex(
      (line, index) =>
        stripCommentPrefix(line).trim() === 'deploy_frontend:' &&
        stripCommentPrefix(workflowLines[index + 1] ?? '').trim() === 'needs:'
    );
    expect(start).not.toBe(-1);
    const needsBlock = workflowLines
      .slice(start, start + 6)
      .map((line) => stripCommentPrefix(line).trim());
    expect(needsBlock).toContain('- deploy_backend');
  });
});

describe('README deployment guide', () => {
  it('states the backend-before-frontend ordering and the failure behaviour', () => {
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8').replace(/\s+/g, ' ');
    expect(readme).toContain(
      '`deploy_frontend` promotes that prebuilt output to Vercel production only after ' +
        '`deploy_backend` succeeds'
    );
    expect(readme).toContain('A failed backend deploy blocks the frontend deploy');
  });
});
