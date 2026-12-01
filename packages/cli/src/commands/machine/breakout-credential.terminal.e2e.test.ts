/**
 * Real POSIX-terminal regressions for `chatroom machine breakout-credential set`.
 *
 * stdin is a genuine pty (so Bun's `isTTY` and raw-mode paths run), while
 * stdout/stderr stay pipes so the test can inspect every channel for leaked
 * input. A small inline Python stdlib harness owns the pty and is launched with
 * `python3 -c`; there is no native module or extra dependency.
 *
 * Windows has no pty in the stdlib harness, so it is skipped there. On macOS and
 * Linux a missing python3 is a loud setup failure, never a silent skip.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const CLI_ENTRY = fileURLToPath(new URL('../../index.ts', import.meta.url));
const CLI_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PTY_TIMEOUT_MS = 15_000;
const PROMPT = 'Breakout credential (input hidden; Enter or Ctrl-D submits; Ctrl-C cancels;';

/**
 * The harness returns one JSON document on stdout. It waits for the prompt on
 * stderr before writing, so bytes cannot be echoed between prompt and raw mode.
 */
const PYTHON_HARNESS = String.raw`
import base64, json, os, pty, selectors, signal, subprocess, sys, time

cfg = json.load(sys.stdin)
master, slave = pty.openpty()
os.set_blocking(master, False)
proc = subprocess.Popen(
    ['bun', 'run', cfg['entry'], *cfg['args']],
    stdin=slave,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    start_new_session=True,
    cwd=cfg['cwd'],
)
os.close(slave)

def live_argv(pid):
    return subprocess.run(
        ['ps', '-o', 'command=', '-p', str(pid)],
        capture_output=True, text=True, check=True,
    ).stdout.strip()

try:
    harness_argv = live_argv(os.getpid())
    cli_argv = live_argv(proc.pid)
except Exception:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        proc.kill()
    proc.wait(timeout=5)
    raise

selector = selectors.DefaultSelector()
selector.register(master, selectors.EVENT_READ, 'master')
selector.register(proc.stdout.fileno(), selectors.EVENT_READ, 'stdout')
selector.register(proc.stderr.fileno(), selectors.EVENT_READ, 'stderr')
channels = {'master': b'', 'stdout': b'', 'stderr': b''}
open_fds = {'master': master, 'stdout': proc.stdout.fileno(), 'stderr': proc.stderr.fileno()}

def drain():
    for key, _ in selector.select(timeout=0.02):
        name = key.data
        try:
            chunk = os.read(open_fds[name], 65536)
        except OSError:
            chunk = b''
        if chunk:
            channels[name] += chunk
        else:
            try:
                selector.unregister(open_fds[name])
            except (KeyError, ValueError):
                pass

prompt_at = None
exit_at = None
timed_out = False
sent = False
wait_for = cfg['wait_for'].encode()
payload = base64.b64decode(cfg['input_b64']) if cfg.get('input_b64') else b''
started = time.time()

while True:
    drain()
    if not sent and wait_for in channels['stderr']:
        prompt_at = time.time()
        if payload:
            os.write(master, payload)
        sent = True
    if proc.poll() is not None:
        exit_at = time.time()
        deadline = time.time() + 0.3
        while time.time() < deadline:
            drain()
        break
    if time.time() - started > cfg['timeout_ms'] / 1000.0:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            proc.kill()
        break

if proc.poll() is None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        proc.kill()
proc.wait(timeout=5)

try:
    selector.close()
except Exception:
    pass
for name in ('stdout', 'stderr'):
    try:
        open_fds[name] and os.close(open_fds[name])
    except OSError:
        pass
try:
    os.close(master)
except OSError:
    pass

print(json.dumps({
    'code': proc.returncode,
    'timed_out': timed_out,
    'prompt_at': prompt_at,
    'exit_at': exit_at,
    'stdout': base64.b64encode(channels['stdout']).decode(),
    'stderr': base64.b64encode(channels['stderr']).decode(),
    'master': base64.b64encode(channels['master']).decode(),
    'harness_argv': harness_argv,
    'cli_argv': cli_argv,
}))
`;

interface PtyResult {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly promptAt: number | null;
  readonly exitAt: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly master: string;
  readonly harnessArgv: string;
  readonly cliArgv: string;
}

interface PtyConfig {
  readonly home: string;
  readonly args: string[];
  readonly input: string;
  readonly timeoutMs?: number;
  /** Harmless marker put only in the child environment, never in argv. */
  readonly argvSentinel?: string;
}

function runInPty(config: PtyConfig): PtyResult {
  // Allowlisted child environment: only what the harness and Bun need to start.
  // Credentials, Convex/breakout overrides and node options stay out.
  const childEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: config.home };
  if (config.argvSentinel !== undefined) {
    childEnv.CHATROOM_PTY_ARGV_SENTINEL = config.argvSentinel;
  }

  const payload = {
    entry: CLI_ENTRY,
    cwd: CLI_ROOT,
    args: ['machine', 'breakout-credential', 'set', ...config.args],
    wait_for: PROMPT,
    input_b64: Buffer.from(config.input, 'utf8').toString('base64'),
    timeout_ms: config.timeoutMs ?? PTY_TIMEOUT_MS,
  };

  const result = spawnSync('python3', ['-c', PYTHON_HARNESS], {
    input: JSON.stringify(payload),
    env: childEnv,
    encoding: 'utf8',
    timeout: PTY_TIMEOUT_MS + 10_000,
  });

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new Error(
        'python3 is required for the POSIX terminal regression tests. Install Python 3 and rerun; this coverage must not be skipped.'
      );
    }
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`pty harness failed (${result.status}): ${result.stderr}`);
  }

  const parsed = JSON.parse(result.stdout) as {
    code: number | null;
    timed_out: boolean;
    prompt_at: number | null;
    exit_at: number | null;
    stdout: string;
    stderr: string;
    master: string;
    harness_argv: string;
    cli_argv: string;
  };
  return {
    code: parsed.code,
    timedOut: parsed.timed_out,
    promptAt: parsed.prompt_at,
    exitAt: parsed.exit_at,
    stdout: Buffer.from(parsed.stdout, 'base64').toString('utf8'),
    stderr: Buffer.from(parsed.stderr, 'base64').toString('utf8'),
    master: Buffer.from(parsed.master, 'base64').toString('utf8'),
    harnessArgv: parsed.harness_argv,
    cliArgv: parsed.cli_argv,
  };
}

function makeHome(): string {
  return mkdtempSync(join(tmpdir(), 'chatroom-credential-pty-'));
}

function readStoredSecret(home: string, url: string, provider: string): string | undefined {
  try {
    const store = JSON.parse(
      readFileSync(join(home, '.chatroom', 'breakout', 'credentials.json'), 'utf8')
    ) as { entries?: Record<string, Record<string, { secret?: string }>> };
    return store.entries?.[url]?.[provider]?.secret;
  } catch {
    return undefined;
  }
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const homes: string[] = [];

afterEach(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
  homes.length = 0;
});

function home(): string {
  const created = makeHome();
  homes.push(created);
  return created;
}

const DEFAULT_URL = 'https://chatroom-cloud.duskfare.com';

describe.skipIf(process.platform === 'win32')('credential input on a real pty', () => {
  it('stores a typed token submitted with Enter and echoes nothing', () => {
    const secret = 'sk-ant-oat-pty-enter';
    const cwd = home();
    const result = runInPty({ home: cwd, args: [], input: `${secret}\r` });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect(result.stdout).not.toContain('Breakout credential (');
    expect(occurrences(result.stderr, PROMPT)).toBe(1);
    expect(`${result.stdout}${result.stderr}${result.master}`).not.toContain(secret);
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBe(secret);
    expect(statSync(join(cwd, '.chatroom', 'breakout', 'credentials.json')).mode & 0o777).toBe(
      0o600
    );
  });

  it('keeps environment and input out of live process arguments', () => {
    const envMarker = 'chatroom-argv-environment-marker-1876';
    const secret = 'sk-ant-oat-argv-input-marker-1876';
    const input = `${secret}\r`;
    const cwd = home();
    const result = runInPty({ home: cwd, args: [], input, argvSentinel: envMarker });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(result.harnessArgv).not.toBe('');
    expect(result.cliArgv).not.toBe('');
    expect(result.harnessArgv).toMatch(/python/i);
    expect(result.harnessArgv).toContain('pty.openpty()');
    expect(result.cliArgv).toMatch(/bun/i);
    expect(result.cliArgv).toContain('breakout-credential');

    const encoded = Buffer.from(input, 'utf8').toString('base64');
    for (const [label, argv] of [
      ['harness', result.harnessArgv],
      ['cli', result.cliArgv],
    ] as const) {
      expect(argv.includes(secret), `${label} argv must not contain the raw input`).toBe(false);
      expect(argv.includes(encoded), `${label} argv must not contain the base64 input`).toBe(false);
      expect(argv.includes(envMarker), `${label} argv must not contain the env marker`).toBe(false);
    }

    expect(result.stdout).toContain(
      '✅ anthropic credential stored for breakout rooms (kind: oauth_token)'
    );
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBe(secret);
    expect(`${result.stdout}${result.stderr}${result.master}`).not.toContain(secret);
  });

  it('stores a typed token submitted with Ctrl-D', () => {
    const secret = 'sk-ant-oat-pty-ctrld';
    const cwd = home();
    const result = runInPty({ home: cwd, args: [], input: `${secret}\u0004` });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('anthropic credential stored');
    expect(`${result.stdout}${result.stderr}${result.master}`).not.toContain(secret);
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBe(secret);
  });

  it('refuses an empty Ctrl-D submission without writing', () => {
    const cwd = home();
    const result = runInPty({ home: cwd, args: [], input: '\u0004' });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      '❌ No credential provided. Pipe the token on stdin or run this command in a terminal.'
    );
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBeUndefined();
  });

  it('cancels partial input with Ctrl-C and exits 130 without a stack', () => {
    const cwd = home();
    const result = runInPty({ home: cwd, args: [], input: 'sk-ant-oat-partial\u0003' });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(130);
    expect(result.stderr).toContain(
      '❌ Credential input cancelled. Nothing was stored. Retry: chatroom machine breakout-credential set --provider anthropic'
    );
    expect(result.stderr).not.toContain('    at ');
    expect(`${result.stdout}${result.stderr}${result.master}`).not.toContain('sk-ant-oat-partial');
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBeUndefined();
  });

  it('exits at the input deadline when no terminator arrives', () => {
    const cwd = home();
    const result = runInPty({
      home: cwd,
      args: ['--input-timeout-seconds', '1'],
      input: 'sk-ant-oat-no-terminator',
    });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Credential input timed out after 1 seconds');
    expect(result.promptAt).not.toBeNull();
    expect(result.exitAt).not.toBeNull();
    expect((result.exitAt ?? 0) - (result.promptAt ?? 0)).toBeGreaterThanOrEqual(0.9);
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBeUndefined();
  });

  it('rejects a bracketed-paste credential and instructs a fresh invocation', () => {
    const cwd = home();
    const result = runInPty({
      home: cwd,
      args: [],
      input: '\u001b[200~sk-ant-oat-paste\u001b[201~\r',
    });

    expect(result.timedOut).toBe(false);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      '❌ Credential contains whitespace or control characters, including terminal paste markers. Nothing was stored. Retry: chatroom machine breakout-credential set --provider anthropic and paste only the credential, without escape sequences or extra lines.'
    );
    expect(readStoredSecret(cwd, DEFAULT_URL, 'anthropic')).toBeUndefined();
  });

  it('creates the credential directory with 0700 permissions', () => {
    const cwd = home();
    mkdirSync(join(cwd, '.chatroom'), { recursive: true, mode: 0o700 });
    const result = runInPty({ home: cwd, args: [], input: 'sk-ant-oat-dir\r' });

    expect(result.code).toBe(0);
    expect(statSync(join(cwd, '.chatroom', 'breakout')).mode & 0o777).toBe(0o700);
  });
});
