/**
 * Real-process regressions for the three waits that used to hang
 * `chatroom machine breakout-credential set` and the matching `remove` sync.
 *
 * Cases spawn the real CLI (`bun run src/index.ts ...`) with a temporary HOME,
 * real stdin/stdout/stderr and a loopback HTTP server standing in for Convex.
 * Nothing in production is mocked or injected: argv parsing, stream input,
 * file storage, the HTTP request body, the 10-second abort and the process exit
 * code are all observed from outside.
 *
 * A lingering child is a test failure, not a pass: the parent watchdog kills
 * and reaps it before resolving.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI_ENTRY = fileURLToPath(new URL('../../index.ts', import.meta.url));
const CLI_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const INPUT_WATCHDOG_MS = 15_000;
const BACKEND_WATCHDOG_MS = 30_000;

const FAKE_ANTHROPIC = 'sk-ant-oat-stdin-hang-fake';
const FAKE_ANTHROPIC_API_KEY = 'sk-ant-api-stdin-hang-fake';
const FAKE_OPENCODE = 'oc-go-stdin-hang-fake';

interface RunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
}

interface RunningCli {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly done: Promise<RunResult>;
}

const liveChildren = new Set<ChildProcessWithoutNullStreams>();
const liveHomes: string[] = [];

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'chatroom-credential-hang-'));
  liveHomes.push(home);
  return home;
}

/** Inherited env with every breakout, auth, session and Convex override removed. */
function baseEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  for (const key of [
    'CHATROOM_BREAKOUT_SESSION',
    'CHATROOM_BREAKOUT_CHATROOM_ID',
    'CHATROOM_CONVEX_URL',
    'CHATROOM_ENABLE_CLIENT_LOGGING',
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

function startCli(options: {
  home: string;
  args: string[];
  env?: Record<string, string>;
  watchdogMs: number;
}): RunningCli {
  const child = spawn('bun', ['run', CLI_ENTRY, ...options.args], {
    cwd: CLI_ROOT,
    env: baseEnv(options.home, options.env),
    stdio: ['pipe', 'pipe', 'pipe'],
  }) as ChildProcessWithoutNullStreams;
  liveChildren.add(child);

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const done = new Promise<RunResult>((resolve) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.watchdogMs);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      liveChildren.delete(child);
      resolve({ code, signal, timedOut });
    });
  });

  return { child, stdout: () => stdout, stderr: () => stderr, done };
}

async function waitFor(
  predicate: () => boolean,
  description: string,
  timeoutMs = 10_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function timeoutNotice(seconds: number): string {
  return `Reading credential from stdin (timeout: ${seconds} seconds). Complete token setup; its output must close stdin. Press Ctrl-C to cancel.`;
}

function storeDir(home: string): string {
  return join(home, '.chatroom', 'breakout');
}

function storePath(home: string): string {
  return join(storeDir(home), 'credentials.json');
}

function readStore(home: string): {
  version: number;
  entries: Record<string, Record<string, { kind: string; secret: string }>>;
} | null {
  try {
    return JSON.parse(readFileSync(storePath(home), 'utf8')) as {
      version: number;
      entries: Record<string, Record<string, { kind: string; secret: string }>>;
    };
  } catch {
    return null;
  }
}

function seedStore(
  home: string,
  url: string,
  entries: Record<string, { kind: string; secret: string; updatedAt: number }>
): void {
  mkdirSync(storeDir(home), { recursive: true, mode: 0o700 });
  writeFileSync(storePath(home), JSON.stringify({ version: 2, entries: { [url]: entries } }), {
    mode: 0o600,
  });
}

function seedMachineAndAuth(home: string, url: string): void {
  mkdirSync(join(home, '.chatroom'), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, '.chatroom', 'machine.json'),
    JSON.stringify({
      version: '1',
      machines: {
        [url]: {
          machineId: 'test-machine',
          hostname: 'test-host',
          os: process.platform,
          registeredAt: '2026-01-01T00:00:00.000Z',
          lastSyncedAt: '2026-01-01T00:00:00.000Z',
          availableHarnesses: [],
          harnessVersions: {},
        },
      },
    }),
    { mode: 0o600 }
  );
  writeFileSync(
    join(home, '.chatroom', 'auth.jsonc'),
    `// test session\n${JSON.stringify({
      version: 2,
      sessions: {
        [url]: { sessionId: 'fake-test-session', createdAt: '2026-01-01T00:00:00.000Z' },
      },
    })}`,
    { mode: 0o600 }
  );
}

beforeEach(() => {
  liveHomes.length = 0;
});

afterEach(async () => {
  for (const child of liveChildren) {
    child.kill('SIGKILL');
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('close', () => resolve());
    });
  }
  liveChildren.clear();
  for (const home of liveHomes) rmSync(home, { recursive: true, force: true });
  liveHomes.length = 0;
});

function setArgs(...extra: string[]): string[] {
  return ['machine', 'breakout-credential', 'set', ...extra];
}

describe('credential input from a real pipe', () => {
  it('exits at the configured limit with exact guidance while stdin stays open and silent', async () => {
    const home = makeHome();
    const run = startCli({
      home,
      args: setArgs('--input-timeout-seconds', '1'),
      watchdogMs: INPUT_WATCHDOG_MS,
    });

    await waitFor(() => run.stderr().includes(timeoutNotice(1)), 'the immediate pipe notice');
    const noticedAt = Date.now();
    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(Date.now() - noticedAt).toBeGreaterThanOrEqual(900);
    expect(Date.now() - noticedAt).toBeLessThan(10_000);
    expect(run.stderr()).toContain(timeoutNotice(1));
    expect(run.stderr()).toContain(
      '❌ Credential input timed out after 1 seconds. Nothing was stored. Complete token setup, then retry: chatroom machine breakout-credential set --provider anthropic. For more time, add --input-timeout-seconds with a larger value (maximum 86400).'
    );
    expect(run.stdout()).toBe('');
    expect(readStore(home)).toBeNull();
  }, 25_000);

  it('exits at the configured limit when a partial line arrives and stdin never closes', async () => {
    const home = makeHome();
    const run = startCli({
      home,
      args: setArgs('--input-timeout-seconds', '1'),
      watchdogMs: INPUT_WATCHDOG_MS,
    });

    run.child.stdin.write('sk-ant-oat-partial\n');
    await waitFor(() => run.stderr().includes(timeoutNotice(1)), 'the immediate pipe notice');
    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(run.stderr()).toContain('Credential input timed out after 1 seconds');
    expect(readStore(home)).toBeNull();
  }, 25_000);

  it('stores a credential from a closed token pipe and reports local truth', async () => {
    const home = makeHome();
    const run = startCli({
      home,
      args: setArgs(),
      watchdogMs: INPUT_WATCHDOG_MS,
    });
    run.child.stdin.write(`${FAKE_ANTHROPIC}\n`);
    run.child.stdin.end();

    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(run.stdout()).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect(run.stderr()).toContain(timeoutNotice(600));
    expect(`${run.stdout()}${run.stderr()}`).not.toContain(FAKE_ANTHROPIC);
    expect(statSync(storePath(home)).mode & 0o777).toBe(0o600);
    expect(statSync(storeDir(home)).mode & 0o777).toBe(0o700);
    expect(readStore(home)?.entries).toMatchObject({
      'https://chatroom-cloud.duskfare.com': {
        anthropic: { kind: 'oauth_token', secret: FAKE_ANTHROPIC },
      },
    });
  }, 25_000);

  it('accepts a delayed producer that closes before the configured limit', async () => {
    const home = makeHome();
    const run = startCli({
      home,
      args: setArgs('--input-timeout-seconds', '5'),
      watchdogMs: INPUT_WATCHDOG_MS,
    });
    run.child.stdin.write('sk-ant-oat-delayed');
    setTimeout(() => run.child.stdin.end('\n'), 600);

    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(run.stdout()).toContain('anthropic credential stored');
    expect(JSON.stringify(readStore(home))).toContain('sk-ant-oat-delayed');
  }, 25_000);

  it('keeps the existing empty-credential refusal for empty EOF', async () => {
    const home = makeHome();
    const run = startCli({ home, args: setArgs(), watchdogMs: INPUT_WATCHDOG_MS });
    run.child.stdin.end();

    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(run.stderr()).toContain(
      '❌ No credential provided. Pipe the token on stdin or run this command in a terminal.'
    );
    expect(readStore(home)).toBeNull();
  }, 25_000);

  it('announces the default 600-second limit and cancels on SIGINT without waiting', async () => {
    const home = makeHome();
    const run = startCli({ home, args: setArgs(), watchdogMs: INPUT_WATCHDOG_MS });

    await waitFor(() => run.stderr().includes(timeoutNotice(600)), 'the default pipe notice');
    run.child.kill('SIGINT');
    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(130);
    expect(run.stderr()).toContain(
      '❌ Credential input cancelled. Nothing was stored. Retry: chatroom machine breakout-credential set --provider anthropic'
    );
    expect(readStore(home)).toBeNull();
  }, 25_000);

  it.each([
    ['an unknown provider', ['--provider', 'openai'], 'Unknown provider "openai"'],
    [
      '--api-key with opencode',
      ['--provider', 'opencode', '--api-key'],
      '--api-key applies to the anthropic provider',
    ],
    [
      'an invalid input timeout',
      ['--input-timeout-seconds', '0'],
      '--input-timeout-seconds must be an integer from 1 to 86400',
    ],
  ])(
    'refuses %s before announcing or reading stdin',
    async (_label, extra, message) => {
      const home = makeHome();
      const run = startCli({ home, args: setArgs(...extra), watchdogMs: INPUT_WATCHDOG_MS });

      const result = await run.done;

      expect(result.timedOut).toBe(false);
      expect(result.code).toBe(1);
      expect(run.stderr()).toContain(message);
      expect(run.stderr()).not.toContain('Reading credential from stdin');
      expect(readStore(home)).toBeNull();
    },
    25_000
  );

  it('refuses a malformed multi-line credential without replacing the stored one', async () => {
    const home = makeHome();
    const existing = 'sk-ant-oat-existing';
    seedStore(home, 'https://chatroom-cloud.duskfare.com', {
      anthropic: { kind: 'oauth_token', secret: existing, updatedAt: 1 },
    });
    const run = startCli({ home, args: setArgs(), watchdogMs: INPUT_WATCHDOG_MS });
    run.child.stdin.end(`sk-ant-oat-ok\n${FAKE_ANTHROPIC}\n`);

    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(run.stderr()).toContain(
      '❌ Credential contains whitespace or control characters, including terminal paste markers. Nothing was stored. Retry: chatroom machine breakout-credential set --provider anthropic and paste only the credential, without escape sequences or extra lines.'
    );
    expect(JSON.stringify(readStore(home))).toContain(existing);
    expect(JSON.stringify(readStore(home))).not.toContain(FAKE_ANTHROPIC);
    expect(run.stdout()).toBe('');
  }, 25_000);

  it.each([
    ['anthropic oauth_token by default', [], FAKE_ANTHROPIC, 'oauth_token'],
    ['anthropic api_key', ['--api-key'], FAKE_ANTHROPIC_API_KEY, 'api_key'],
    ['opencode api_key', ['--provider', 'opencode'], FAKE_OPENCODE, 'api_key'],
  ])(
    'stores %s from a closed pipe',
    async (_label, extra, secret, kind) => {
      const home = makeHome();
      const run = startCli({ home, args: setArgs(...extra), watchdogMs: INPUT_WATCHDOG_MS });
      run.child.stdin.end(`${secret}\n`);

      const result = await run.done;

      expect(result.timedOut).toBe(false);
      expect(result.code).toBe(0);
      const provider = extra.includes('opencode') ? 'opencode' : 'anthropic';
      const stored = readStore(home);
      const entry = stored?.entries['https://chatroom-cloud.duskfare.com']?.[provider];
      expect(entry).toMatchObject({ kind, secret });
      expect(`${run.stdout()}${run.stderr()}`).not.toContain(secret);
      expect(extra.join(' ')).not.toContain(secret);
    },
    25_000
  );
});

interface RecordedRequest {
  readonly path: string;
  readonly body: string;
  readonly args: Record<string, unknown>;
}

type ServerMode = 'success' | 'stall' | 'stall-body';

interface Loopback {
  readonly url: string;
  readonly requests: RecordedRequest[];
  readonly aborted: () => boolean;
  readonly close: () => Promise<void>;
}

async function startLoopback(mode: ServerMode): Promise<Loopback> {
  const requests: RecordedRequest[] = [];
  let aborted = false;
  const sockets = new Set<Socket>();

  const server: Server = createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const parsed = JSON.parse(body) as { path: string; args: [Record<string, unknown>] };
      requests.push({ path: parsed.path, body, args: parsed.args[0] ?? {} });
      res.on('close', () => {
        if (!res.writableEnded) aborted = true;
      });
      if (mode === 'success') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'success', value: { success: true }, logLines: [] }));
        return;
      }
      if (mode === 'stall-body') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.flushHeaders();
        res.write('{"status":');
        return;
      }
      // 'stall': accept the request and never answer.
    })();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    aborted: () => aborted,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    },
  };
}

function seededHome(url: string): string {
  const home = makeHome();
  seedMachineAndAuth(home, url);
  return home;
}

function expectPresenceOnly(request: RecordedRequest, expected: Record<string, unknown>): void {
  expect(request.path).toBe('breakoutRooms:updateMachineBreakoutCredentialStatus');
  expect(Object.keys(request.args).sort()).toEqual(
    [...Object.keys(expected), 'sessionId', 'machineId'].sort()
  );
  expect(request.args).toMatchObject(expected);
  expect(request.args).toMatchObject({ sessionId: 'fake-test-session', machineId: 'test-machine' });
}

describe('backend presence sync over real HTTP', () => {
  it('sends one successful presence-only mutation and exits 0', async () => {
    const server = await startLoopback('success');
    try {
      const home = seededHome(server.url);
      const run = startCli({
        home,
        args: setArgs(),
        env: { CHATROOM_CONVEX_URL: server.url },
        watchdogMs: BACKEND_WATCHDOG_MS,
      });
      run.child.stdin.end(`${FAKE_ANTHROPIC}\n`);

      const result = await run.done;

      expect(result.timedOut).toBe(false);
      expect(result.code).toBe(0);
      expect(server.requests).toHaveLength(1);
      expectPresenceOnly(server.requests[0]!, {
        provider: 'anthropic',
        configured: true,
        kind: 'oauth_token',
      });
      expect(JSON.stringify(server.requests[0])).not.toContain(FAKE_ANTHROPIC);
      expect(run.stdout()).toContain(
        '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
      );
    } finally {
      await server.close();
    }
  }, 45_000);

  it('exits 1 with retry guidance on an ordinary network rejection', async () => {
    const probe = await startLoopback('success');
    const url = probe.url;
    await probe.close();
    const home = seededHome(url);
    const run = startCli({
      home,
      args: setArgs(),
      env: { CHATROOM_CONVEX_URL: url },
      watchdogMs: BACKEND_WATCHDOG_MS,
    });
    run.child.stdin.end(`${FAKE_ANTHROPIC}\n`);

    const result = await run.done;

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(run.stdout()).toContain('anthropic credential stored');
    expect(run.stderr()).toContain('Backend credential status was not confirmed');
    expect(run.stderr()).toContain('The credential is stored locally');
    expect(run.stderr()).toContain(
      'retry: chatroom machine breakout-credential set --provider anthropic (provide the credential again).'
    );
    expect(JSON.stringify(readStore(home))).toContain(FAKE_ANTHROPIC);
  }, 45_000);

  const stallModes: [string, ServerMode][] = [
    ['an unanswered accepted request', 'stall'],
    ['a response whose JSON body never arrives', 'stall-body'],
  ];

  it.each(stallModes)(
    'set aborts after 10 seconds and keeps local truth for %s',
    async (_label, mode) => {
      const server = await startLoopback(mode);
      try {
        const home = seededHome(server.url);
        const run = startCli({
          home,
          args: setArgs(),
          env: { CHATROOM_CONVEX_URL: server.url },
          watchdogMs: BACKEND_WATCHDOG_MS,
        });
        run.child.stdin.end(`${FAKE_ANTHROPIC}\n`);

        await waitFor(
          () => run.stdout().includes('anthropic credential stored'),
          'local set confirmation while the backend stalls',
          15_000
        );
        const confirmedAt = Date.now();
        const result = await run.done;
        const elapsed = Date.now() - confirmedAt;

        expect(result.timedOut).toBe(false);
        expect(result.code).toBe(1);
        expect(elapsed).toBeGreaterThanOrEqual(9_000);
        expect(elapsed).toBeLessThan(20_000);
        expect(run.stderr()).toContain(
          'Backend credential status was not confirmed (timed out after 10 seconds).'
        );
        expect(run.stderr()).toContain('The credential is stored locally');
        expect(run.stderr()).toContain(
          'retry: chatroom machine breakout-credential set --provider anthropic (provide the credential again).'
        );
        expect(JSON.stringify(readStore(home))).toContain(FAKE_ANTHROPIC);
        expect(server.requests).toHaveLength(1);
        expectPresenceOnly(server.requests[0]!, {
          provider: 'anthropic',
          configured: true,
          kind: 'oauth_token',
        });
        expect(JSON.stringify(server.requests[0])).not.toContain(FAKE_ANTHROPIC);
        await waitFor(() => server.aborted(), 'the aborted request socket to close');
      } finally {
        await server.close();
      }
    },
    60_000
  );

  it.each(stallModes)(
    'remove aborts after 10 seconds and keeps local truth for %s',
    async (_label, mode) => {
      const server = await startLoopback(mode);
      try {
        const home = seededHome(server.url);
        seedStore(home, server.url, {
          anthropic: { kind: 'oauth_token', secret: FAKE_ANTHROPIC, updatedAt: 1 },
        });
        const run = startCli({
          home,
          args: ['machine', 'breakout-credential', 'remove'],
          env: { CHATROOM_CONVEX_URL: server.url },
          watchdogMs: BACKEND_WATCHDOG_MS,
        });

        await waitFor(
          () => run.stdout().includes('anthropic credential removed'),
          'local removal confirmation while the backend stalls',
          15_000
        );
        const confirmedAt = Date.now();
        const result = await run.done;
        const elapsed = Date.now() - confirmedAt;

        expect(result.timedOut).toBe(false);
        expect(result.code).toBe(1);
        expect(elapsed).toBeGreaterThanOrEqual(9_000);
        expect(elapsed).toBeLessThan(20_000);
        expect(run.stdout()).toContain('anthropic: not configured');
        expect(run.stderr()).toContain(
          'Backend credential status was not confirmed (timed out after 10 seconds).'
        );
        expect(run.stderr()).toContain('The local removal is complete');
        expect(run.stderr()).toContain(
          'retry: chatroom machine breakout-credential remove --provider anthropic.'
        );
        expect(readStore(home)?.entries[server.url]?.anthropic).toBeUndefined();
        expect(server.requests).toHaveLength(1);
        expectPresenceOnly(server.requests[0]!, {
          provider: 'anthropic',
          configured: false,
        });
        await waitFor(() => server.aborted(), 'the aborted request socket to close');
      } finally {
        await server.close();
      }
    },
    60_000
  );
});
