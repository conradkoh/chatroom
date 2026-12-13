// fallow-ignore-file code-duplication
/**
 * Build the fleet image locally.
 *
 * This is the offline fallback for a host that cannot reach the registry. CI
 * publishes the same canonical reference from
 * `.github/workflows/publish-fleet-image.yml`.
 *
 * 1. Pack the CLI tarball with `bun run publish:prepare` (also builds `dist`
 *    when it is missing).
 * 2. Copy the tarball into a minimal build context.
 * 3. Build the canonical reference for the host architecture.
 */

import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { fleetImageRef } from '../src/daemon/ephemeral/image.js';

const cliRoot = join(import.meta.dir, '..');
const contextDir = join(cliRoot, '.ephemeral-image');
const dockerfile = join(cliRoot, 'docker', 'ephemeral', 'Dockerfile');

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function readVersion(): string {
  const manifest = JSON.parse(readFileSync(join(cliRoot, 'package.json'), 'utf8')) as {
    version?: string;
  };
  if (!manifest.version) throw new Error('package.json has no version');
  return manifest.version;
}

function prepareTarball(version: string): string {
  execSync('bun run publish:prepare', { cwd: cliRoot, stdio: 'inherit' });
  const tarball = join(cliRoot, '.npm-publish', `chatroom-cli-${version}.tgz`);
  if (!existsSync(tarball)) throw new Error(`Expected tarball is missing: ${tarball}`);
  return tarball;
}

function main(): void {
  const version = readVersion();
  const tarball = prepareTarball(version);

  rmSync(contextDir, { recursive: true, force: true });
  mkdirSync(contextDir, { recursive: true });
  copyFileSync(tarball, join(contextDir, `chatroom-cli-${version}.tgz`));

  const image = fleetImageRef(version);
  console.log(`\nBuilding ${image} for the host architecture...\n`);
  run('docker', ['build', '-f', dockerfile, '-t', image, contextDir], cliRoot);

  const built = readdirSync(contextDir);
  console.log(`\n✅ Built ${image}`);
  console.log(`   Context: ${contextDir} (${built.join(', ')})`);
}

main();
