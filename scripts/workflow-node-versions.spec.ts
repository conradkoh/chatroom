import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

// Every workflow installs the same Node major, so the test job, the E2E job,
// and the optional Vercel frontend jobs run on the same runtime. Commented
// steps count too: a downstream project inherits the commented deploy-prod
// block as written.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflowsDir = join(repoRoot, '.github/workflows');
const workflowFiles = readdirSync(workflowsDir)
  .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
  .sort();

function stripCommentPrefix(line: string): string {
  return line.replace(/^\s*#\s?/, '');
}

type WorkflowVersionEntry = { file: string; version: string };

function versionEntries(pattern: RegExp): WorkflowVersionEntry[] {
  return workflowFiles.flatMap((file) => {
    const text = readFileSync(join(workflowsDir, file), 'utf8');
    return text.split('\n').flatMap((line) => {
      const match = stripCommentPrefix(line).match(pattern);
      return match ? [{ file, version: match[1] }] : [];
    });
  });
}

function nodeVersionEntries(): WorkflowVersionEntry[] {
  return versionEntries(/^\s*node-version:\s*['"]?([^'"\s#]+)/);
}

function vercelNodeVersionEntries(): WorkflowVersionEntry[] {
  return versionEntries(/^\s*nodeVersion:\s*['"]?([^'"\s#]+)/);
}

describe('workflow Node version', () => {
  it('sets Node 26 in every workflow that configures a Node version', () => {
    const entries = nodeVersionEntries();
    for (const file of ['ci.yml', 'deploy-prod.yml', 'e2e.yml']) {
      expect(entries.some((entry) => entry.file === file)).toBe(true);
    }
    const drifted = entries
      .filter((entry) => entry.version !== '26')
      .map((entry) => `${entry.file}: node-version ${entry.version}`);
    expect(drifted).toEqual([]);
  });

  it('sets the Vercel project nodeVersion to 26.x in deploy-prod.yml', () => {
    const entries = vercelNodeVersionEntries();
    expect(entries).toContainEqual({ file: 'deploy-prod.yml', version: '26.x' });
    const drifted = entries
      .filter((entry) => entry.version !== '26.x')
      .map((entry) => `${entry.file}: nodeVersion ${entry.version}`);
    expect(drifted).toEqual([]);
  });
});
