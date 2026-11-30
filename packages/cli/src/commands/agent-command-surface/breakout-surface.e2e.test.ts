/**
 * End-to-end evidence for the breakout command surface.
 *
 * Spawns the real CLI (`bun run src/index.ts`) with piped stdin and a temp HOME,
 * so argv parsing, binding refusals, exit codes and output are exercised exactly
 * as a user or container agent sees them. No backend is contacted.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  const ANTHROPIC = 'sk-ant-oat-e2e-secret';
  const OPENCODE = 'oc-go-e2e-secret';
  const LEGACY_URL = 'http://legacy.test:3210';
  let home: string;

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), 'chatroom-credential-e2e-'));
  });

  afterAll(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const storeDir = (): string => join(home, '.chatroom', 'breakout');
  const storePath = (): string => join(storeDir(), 'credentials.json');

  it(
    'refuses --api-key with the opencode provider',
    () => {
      const result = runCli(
        home,
        ['machine', 'breakout-credential', 'set', '--provider', 'opencode', '--api-key'],
        {},
        `${OPENCODE}\n`
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain('--api-key applies to the anthropic provider');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'stores the anthropic credential from stdin without echoing it, in a 0600 file under a 0700 directory',
    () => {
      const result = runCli(home, ['machine', 'breakout-credential', 'set'], {}, `${ANTHROPIC}\n`);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain(ANTHROPIC);

      expect(statSync(storePath()).mode & 0o777).toBe(0o600);
      expect(statSync(storeDir()).mode & 0o777).toBe(0o700);
      const store = JSON.parse(readFileSync(storePath(), 'utf8')) as {
        version: number;
        entries: Record<string, Record<string, { kind: string; secret: string }>>;
      };
      expect(store.version).toBe(2);
      const urls = Object.values(store.entries);
      expect(urls).toHaveLength(1);
      expect(urls[0]?.anthropic).toMatchObject({ kind: 'oauth_token', secret: ANTHROPIC });
      expect(urls[0]).not.toHaveProperty('opencode');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'reports anthropic configured and opencode not configured from status',
    () => {
      const result = runCli(home, ['machine', 'breakout-credential', 'status']);

      expect(result.status).toBe(0);
      expect(result.stdout.split('\n').filter(Boolean)).toEqual([
        'anthropic: configured, kind: oauth_token',
        'opencode: not configured',
      ]);
      expect(`${result.stdout}${result.stderr}`).not.toContain(ANTHROPIC);
    },
    CLI_TIMEOUT_MS
  );

  it(
    'stores the opencode key from stdin without echoing it and reports both providers',
    () => {
      const result = runCli(
        home,
        ['machine', 'breakout-credential', 'set', '--provider', 'opencode'],
        {},
        `${OPENCODE}\n`
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        '✅ opencode credential stored for breakout rooms (kind: api_key)'
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain(OPENCODE);

      const status = runCli(home, ['machine', 'breakout-credential', 'status']);
      expect(status.stdout.split('\n').filter(Boolean)).toEqual([
        'anthropic: configured, kind: oauth_token',
        'opencode: configured, kind: api_key',
      ]);
    },
    CLI_TIMEOUT_MS
  );

  it(
    'removes anthropic by default and then opencode, reporting each as not configured',
    () => {
      const removeAnthropic = runCli(home, ['machine', 'breakout-credential', 'remove']);
      expect(removeAnthropic.status).toBe(0);
      expect(removeAnthropic.stdout).toContain(
        '✅ anthropic credential removed for breakout rooms'
      );
      expect(removeAnthropic.stdout).toContain('anthropic: not configured');

      const statusAfterAnthropic = runCli(home, ['machine', 'breakout-credential', 'status']);
      expect(statusAfterAnthropic.stdout.split('\n').filter(Boolean)).toEqual([
        'anthropic: not configured',
        'opencode: configured, kind: api_key',
      ]);

      const removeOpencode = runCli(home, [
        'machine',
        'breakout-credential',
        'remove',
        '--provider',
        'opencode',
      ]);
      expect(removeOpencode.status).toBe(0);
      expect(removeOpencode.stdout).toContain('opencode: not configured');
    },
    CLI_TIMEOUT_MS
  );

  it(
    'reads a legacy claude-credential.json as anthropic on a legacy-only machine',
    () => {
      const legacyHome = mkdtempSync(join(tmpdir(), 'chatroom-credential-legacy-e2e-'));
      try {
        mkdirSync(join(legacyHome, '.chatroom', 'breakout'), { recursive: true, mode: 0o700 });
        writeFileSync(
          join(legacyHome, '.chatroom', 'breakout', 'claude-credential.json'),
          JSON.stringify({
            version: 1,
            entries: {
              [LEGACY_URL]: { kind: 'oauth_token', secret: ANTHROPIC, updatedAt: 1 },
            },
          }),
          { mode: 0o600 }
        );

        const result = runCli(legacyHome, ['machine', 'breakout-credential', 'status'], {
          CHATROOM_CONVEX_URL: LEGACY_URL,
        });

        expect(result.status).toBe(0);
        expect(result.stdout.split('\n').filter(Boolean)).toEqual([
          'anthropic: configured, kind: oauth_token',
          'opencode: not configured',
        ]);
      } finally {
        rmSync(legacyHome, { recursive: true, force: true });
      }
    },
    CLI_TIMEOUT_MS
  );
});
