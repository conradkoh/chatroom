/**
 * End-to-end evidence for the breakout command surface.
 *
 * Spawns the real CLI (`bun run src/index.ts`) with piped stdin and a temp HOME,
 * so argv parsing, binding refusals, exit codes and output are exercised exactly
 * as a user or container agent sees them. No backend is contacted.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI_ENTRY = fileURLToPath(new URL('../../index.ts', import.meta.url));
const CLI_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const ROOM_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ROOM_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const SESSION = 'session-1';

/** Inherited env with breakout and Convex overrides removed, so each case sets its own. */
function baseEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.CHATROOM_BREAKOUT_SESSION;
  delete env.CHATROOM_BREAKOUT_CHATROOM_ID;
  delete env.CHATROOM_CONVEX_URL;
  return { ...env, ...extra };
}

function runCli(home: string, args: string[], extra: Record<string, string> = {}, input = '') {
  const result = spawnSync('bun', ['run', CLI_ENTRY, ...args], {
    cwd: CLI_ROOT,
    encoding: 'utf8',
    input,
    env: baseEnv(home, extra),
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

const CLI_TIMEOUT_MS = 60_000;

describe('breakout command surface (spawned CLI)', () => {
  let home: string;

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-breakout-e2e-'));
  });

  afterAll(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it(
    'refuses `breakout handoff` outside a container with BREAKOUT_CREDENTIAL_MISSING',
    () => {
      const result = runCli(home, [
        'breakout',
        'handoff',
        `--chatroom-id=${ROOM_A}`,
        '--role=builder',
        '--next-role=user',
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('BREAKOUT_CREDENTIAL_MISSING');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'refuses `breakout handoff` against another room with BREAKOUT_ROOM_MISMATCH',
    () => {
      const result = runCli(
        home,
        ['breakout', 'handoff', `--chatroom-id=${ROOM_B}`, '--role=builder', '--next-role=user'],
        { CHATROOM_BREAKOUT_SESSION: SESSION, CHATROOM_BREAKOUT_CHATROOM_ID: ROOM_A }
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('BREAKOUT_ROOM_MISMATCH');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'refuses main `handoff` inside a breakout shell and names the breakout command',
    () => {
      const result = runCli(
        home,
        ['handoff', `--chatroom-id=${ROOM_A}`, '--role=builder', '--next-role=user'],
        { CHATROOM_BREAKOUT_SESSION: SESSION, CHATROOM_BREAKOUT_CHATROOM_ID: ROOM_A }
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('chatroom breakout handoff');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'does not register `messages send` on the breakout surface',
    () => {
      const result = runCli(home, [
        'breakout',
        'messages',
        'send',
        `--chatroom-id=${ROOM_A}`,
        '--content=hello',
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/unknown command/i);
    },
    CLI_TIMEOUT_MS
  );

  it(
    'no longer answers the retired `artifact` group',
    () => {
      const result = runCli(home, [
        'artifact',
        'view',
        `--chatroom-id=${ROOM_A}`,
        '--artifact-id=x',
      ]);

      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/unknown command/i);
    },
    CLI_TIMEOUT_MS
  );

  it(
    'registers the document group on the main surface',
    () => {
      const result = runCli(home, ['document', '--help']);

      expect(result.status).toBe(0);
      for (const subcommand of [
        'publish',
        'revise',
        'read',
        'read-many',
        'list',
        'view-template',
      ]) {
        expect(result.stdout).toContain(subcommand);
      }
    },
    CLI_TIMEOUT_MS
  );

  it(
    'registers the document group on the breakout surface',
    () => {
      const result = runCli(home, ['breakout', 'document', '--help']);

      expect(result.status).toBe(0);
      for (const subcommand of [
        'publish',
        'revise',
        'read',
        'read-many',
        'list',
        'view-template',
      ]) {
        expect(result.stdout).toContain(subcommand);
      }
    },
    CLI_TIMEOUT_MS
  );
});

describe('machine breakout-credential round trip (spawned CLI)', () => {
  const SECRET = 'sk-ant-oat-e2e-secret';
  let home: string;

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-credential-e2e-'));
  });

  afterAll(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it(
    'stores the piped credential without echoing it, with a 0600 file',
    () => {
      const result = runCli(home, ['machine', 'breakout-credential', 'set'], {}, `${SECRET}\n`);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        '✅ Claude credential stored for breakout rooms (kind: oauth_token)'
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain(SECRET);

      const storePath = join(home, '.chatroom', 'breakout', 'claude-credential.json');
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
      const store = JSON.parse(readFileSync(storePath, 'utf8')) as {
        version: number;
        entries: Record<string, { kind: string; secret: string }>;
      };
      expect(store.version).toBe(1);
      const entries = Object.values(store.entries);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ kind: 'oauth_token', secret: SECRET });
    },
    CLI_TIMEOUT_MS
  );

  it(
    'reports the stored kind from status',
    () => {
      const result = runCli(home, ['machine', 'breakout-credential', 'status']);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('configured: yes, kind: oauth_token');
      expect(`${result.stdout}${result.stderr}`).not.toContain(SECRET);
    },
    CLI_TIMEOUT_MS
  );

  it(
    'removes the entry and reports it',
    () => {
      const result = runCli(home, ['machine', 'breakout-credential', 'remove']);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('configured: false');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'reports no credential after removal',
    () => {
      const result = runCli(home, ['machine', 'breakout-credential', 'status']);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('configured: no');
    },
    CLI_TIMEOUT_MS
  );
});
