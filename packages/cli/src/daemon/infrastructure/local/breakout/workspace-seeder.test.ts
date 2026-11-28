import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedBreakoutWorkspace } from './workspace-seeder.js';

const CHATROOM_ID = 'abcdef1234567890';

let root: string;
let parent: string;
let parentHead: string;

function git(args: string[], cwd: string): string {
  return execFileSync(
    'git',
    ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim();
}

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'breakout-seed-'));
  parent = join(root, 'parent');
  await fs.mkdir(parent);
  git(['init', '-q'], parent);
  await fs.writeFile(join(parent, 'a.txt'), 'committed\n');
  await fs.writeFile(join(parent, 'README.md'), '# parent\n');
  git(['add', '-A'], parent);
  git(['commit', '-q', '-m', 'init'], parent);
  parentHead = git(['rev-parse', 'HEAD'], parent);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const target = () => join(root, 'room', 'workspace');

describe.skipIf(process.platform === 'win32')('seedBreakoutWorkspace', () => {
  it('clones the parent at HEAD onto the room branch', async () => {
    const result = await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: parent, targetDir: target(), chatroomId: CHATROOM_ID }
    );

    expect(result).toEqual({ ok: true, branch: 'breakout/abcdef12' });
    expect(git(['rev-parse', 'HEAD'], target())).toBe(parentHead);
    expect(git(['rev-parse', '--abbrev-ref', 'HEAD'], target())).toBe('breakout/abcdef12');
    expect(await fs.readFile(join(target(), 'a.txt'), 'utf8')).toBe('committed\n');
    expect(await fs.readFile(join(target(), 'README.md'), 'utf8')).toBe('# parent\n');
  });

  it('is idempotent: a second run leaves the room branch and its commits untouched', async () => {
    await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: parent, targetDir: target(), chatroomId: CHATROOM_ID }
    );
    await fs.writeFile(join(target(), 'room.txt'), 'room work\n');
    git(['add', '-A'], target());
    git(['commit', '-q', '-m', 'room work'], target());
    const roomHead = git(['rev-parse', 'HEAD'], target());

    const again = await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: parent, targetDir: target(), chatroomId: CHATROOM_ID }
    );

    expect(again).toEqual({ ok: true, branch: 'breakout/abcdef12' });
    expect(git(['rev-parse', 'HEAD'], target())).toBe(roomHead);
  });

  it('does not copy uncommitted parent changes', async () => {
    await fs.writeFile(join(parent, 'a.txt'), 'uncommitted edit\n');
    await fs.writeFile(join(parent, 'untracked.txt'), 'not committed\n');

    await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: parent, targetDir: target(), chatroomId: CHATROOM_ID }
    );

    expect(await fs.readFile(join(target(), 'a.txt'), 'utf8')).toBe('committed\n');
    await expect(fs.stat(join(target(), 'untracked.txt'))).rejects.toThrow();
  });

  it('leaves the clone without an origin when the parent has none', async () => {
    await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: parent, targetDir: target(), chatroomId: CHATROOM_ID }
    );

    expect(git(['remote'], target())).toBe('');
  });

  it('keeps the parent origin URL when the parent has one', async () => {
    git(['remote', 'add', 'origin', 'https://example.com/x.git'], parent);

    await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: parent, targetDir: target(), chatroomId: CHATROOM_ID }
    );

    expect(git(['remote', 'get-url', 'origin'], target())).toBe('https://example.com/x.git');
  });

  it('reports BREAKOUT_SEED_FAILED when the source is not a repository', async () => {
    const notARepo = join(root, 'not-a-repo');
    await fs.mkdir(notARepo);

    const result = await seedBreakoutWorkspace(
      {},
      { sourceWorkingDir: notARepo, targetDir: target(), chatroomId: CHATROOM_ID }
    );

    expect(result).toMatchObject({ ok: false, code: 'BREAKOUT_SEED_FAILED' });
  });
});
