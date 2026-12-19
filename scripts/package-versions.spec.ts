import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'bun:test';

import {
  bumpMinorAndSyncAll,
  bumpMinorVersion,
  parseSemver,
  readPackageJson,
  syncAllPackageVersions,
  WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS,
} from './package-versions';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function createPackages(rootVersion = '0.0.0'): string {
  const repoRoot = mkdtempSync(join(tmpdir(), 'pkg-versions-'));
  for (const rel of WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS) {
    const path = join(repoRoot, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({ name: 'test', version: rel === 'package.json' ? rootVersion : '0.0.0' })
    );
  }
  return repoRoot;
}

describe('package-versions', () => {
  it('parses and bumps valid versions', () => {
    expect(parseSemver('1.1.0')).toEqual({ major: 1, minor: 1, patch: 0 });
    expect(bumpMinorVersion('1.1.0')).toBe('1.2.0');
    expect(bumpMinorVersion('1.2.9')).toBe('1.3.0');
  });

  it('syncs all workspace package versions', () => {
    const repoRoot = createPackages();
    try {
      syncAllPackageVersions(repoRoot, '2.0.0');
      for (const rel of WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS) {
        expect(JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')).version).toBe('2.0.0');
      }
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  it('bumps from root and syncs all packages', () => {
    const repoRoot = createPackages('1.1.0');
    try {
      expect(bumpMinorAndSyncAll(repoRoot)).toBe('1.2.0');
      for (const rel of WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS) {
        expect(JSON.parse(readFileSync(join(repoRoot, rel), 'utf8')).version).toBe('1.2.0');
      }
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});

describe('tracked workspace manifests', () => {
  it('share the root version', () => {
    // A release that edits only some manifests fails here. Root is the version SSOT.
    const rootVersion = readPackageJson(REPO_ROOT, 'package.json').version;
    expect(rootVersion).toMatch(/^\d+\.\d+\.\d+$/);

    const versionsByManifest = Object.fromEntries(
      WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS.map((rel) => [
        rel,
        readPackageJson(REPO_ROOT, rel).version,
      ])
    );
    const expectedVersions = Object.fromEntries(
      WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS.map((rel) => [rel, rootVersion])
    );

    expect(versionsByManifest).toEqual(expectedVersions);
  });

  it('lists every manifest on disk', () => {
    // A new workspace package must join the version sync. Discover the manifests from disk
    // so a forgotten entry fails here instead of drifting silently.
    const discovered = ['apps', 'packages', 'services']
      .flatMap((group) =>
        readdirSync(join(REPO_ROOT, group), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(group, entry.name, 'package.json'))
      )
      .filter((rel) => existsSync(join(REPO_ROOT, rel)));

    const listed: string[] = WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS.filter(
      (rel) => rel !== 'package.json'
    );

    expect(listed.sort()).toEqual(discovered.sort());
    expect(WORKSPACE_PACKAGE_JSON_RELATIVE_PATHS).toContain('package.json');
  });
});
