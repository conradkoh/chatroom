/**
 * AntigravitySdkAgentService behaviour over the real binding.
 *
 * The only substitution is the `spawn` port: the bridge launches the Node
 * fixture instead of the Python sidecar, so protocol parsing, ACK ordering,
 * exit replay and process-group teardown all run for real.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ANTIGRAVITY_FIXTURE_PATH,
  antigravityFixtureEnv,
  createAntigravityFixtureSpawn,
  probeCalls,
  sessionCalls,
  waitUntil,
  type AntigravityFixtureSpawn,
} from '../../../../../../testing/antigravity-sidecar-fixture.js';
import { createSpawnPrompt } from '../../../../../domain/entities/spawn-prompt.js';
import type { SpawnResult, SpawnOptions } from '../remote-agent-service.js';
import type { TurnCompletionResult } from '../turn-completion.js';
import type { AntigravitySdkAgentServiceDeps } from './antigravity-sdk-agent-service.js';
import { AntigravitySdkAgentService } from './index.js';

const MODEL = 'gemini-4-hydrogen';
const MISSING_KEY_MESSAGE =
  'Antigravity SDK requires GEMINI_API_KEY. Set it in the environment that starts the Chatroom daemon and restart the daemon.';

interface Harness {
  fixture: AntigravityFixtureSpawn;
  service: AntigravitySdkAgentService;
  track: ReturnType<typeof vi.fn>;
  untrack: ReturnType<typeof vi.fn>;
}

interface Collected {
  turnResults: TurnCompletionResult[];
  agentEnds: number;
  assistantText: string;
  progress: number;
  firstProgress: number;
  logLines: string[];
  exits: { code: number | null; signal: string | null }[];
}

const services: { service: AntigravitySdkAgentService; pid: number }[] = [];
const fixtures: AntigravityFixtureSpawn[] = [];
const tempDirs: string[] = [];
const looseChildren: ReturnType<typeof spawn>[] = [];

function createHarness(env: NodeJS.ProcessEnv = {}): Harness {
  const fixture = createAntigravityFixtureSpawn();
  fixtures.push(fixture);
  const track = vi.fn();
  const untrack = vi.fn();
  const deps: Partial<AntigravitySdkAgentServiceDeps> = {
    spawn: fixture.spawn,
    env: antigravityFixtureEnv(env),
    orphanTracker: { track, untrack },
  };
  const service = new AntigravitySdkAgentService(deps);
  return { fixture, service, track, untrack };
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'antigravity-service-'));
  tempDirs.push(dir);
  return dir;
}

function spawnOptions(overrides: Partial<SpawnOptions> = {}): SpawnOptions {
  return {
    workingDir: tempDir(),
    prompt: createSpawnPrompt('Do the work'),
    systemPrompt: 'You are the builder for this chatroom.',
    model: MODEL,
    context: { machineId: 'machine-1', chatroomId: 'chatroom-1', role: 'builder' },
    resolvedConvexUrl: 'http://127.0.0.1:3210',
    ...overrides,
  };
}

function track(service: AntigravitySdkAgentService, pid: number): number {
  services.push({ service, pid });
  return pid;
}

function collect(result: SpawnResult): Collected {
  const collected: Collected = {
    turnResults: [],
    agentEnds: 0,
    assistantText: '',
    progress: 0,
    firstProgress: 0,
    logLines: [],
    exits: [],
  };
  result.onTurnResult?.((terminal) => collected.turnResults.push(terminal));
  result.onAgentEnd?.(() => {
    collected.agentEnds += 1;
  });
  result.onAssistantText?.((text) => {
    collected.assistantText += text;
  });
  result.onLogLine?.((line) => collected.logLines.push(line));
  result.onExit?.((info) => collected.exits.push({ code: info.code, signal: info.signal }));
  result.activityEmitter?.onActivity((signal) => {
    if (signal.kind !== 'progress') return;
    collected.progress += 1;
    if (signal.isFirstForTurn) collected.firstProgress += 1;
  });
  return collected;
}

/** Stop every session this test opened, then remove its children and temp dirs. */
async function cleanup(): Promise<void> {
  for (const { service, pid } of services.splice(0)) {
    await service.stop(pid).catch(() => undefined);
  }
  for (const child of looseChildren.splice(0)) {
    if (child.exitCode === null && !child.killed) {
      try {
        process.kill(-(child.pid ?? 0), 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }
  }
  for (const fixture of fixtures.splice(0)) {
    for (const child of fixture.children) {
      if (child.exitCode === null && !child.killed) child.kill('SIGKILL');
    }
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

afterEach(cleanup);

describe('AntigravitySdkAgentService detection', () => {
  it('detects the installed wheel and reports the SDK version', async () => {
    const { service } = createHarness({
      FAKE_PROBE: 'installed',
      FAKE_VERSION: '0.1.24',
      GEMINI_API_KEY: undefined,
    });

    await expect(service.isInstalled()).resolves.toBe(true);
    await expect(service.getVersion()).resolves.toEqual({ version: '0.1.24', major: 0 });

    const models = await service.listModels();
    expect(models).toEqual(['gemini-4-hydrogen']);
    const again = await service.listModels();
    expect(again).toEqual(['gemini-4-hydrogen']);
    expect(again).not.toBe(models);
  });

  it('shares one in-flight probe and re-probes after it settles', async () => {
    const { fixture, service } = createHarness({ GEMINI_API_KEY: undefined });

    const [installed, version, detection] = await Promise.all([
      service.isInstalled(),
      service.getVersion(),
      service.detectInstallation(),
    ]);
    expect(installed).toBe(true);
    expect(version).toEqual({ version: '0.1.24', major: 0 });
    expect(detection).toEqual({ _tag: 'Installed' });
    expect(probeCalls(fixture.calls)).toHaveLength(1);

    await service.getVersion();
    expect(probeCalls(fixture.calls)).toHaveLength(2);

    const call = probeCalls(fixture.calls)[0];
    expect(call).toBeDefined();
    expect(call?.command).toBe(process.execPath);
    expect(call?.args.slice(0, 3)).toEqual(['-I', '-B', '-u']);
    const script = call?.args[3] ?? '';
    expect(existsSync(script)).toBe(true);
    expect(script.endsWith('antigravity-sidecar.py')).toBe(true);
    expect(call?.args[4]).toBe('--probe');
    expect(call?.env.GEMINI_API_KEY).toBeUndefined();
  });

  it('maps unavailable to NotInstalled and a probe failure to a one-attempt DetectionError', async () => {
    const unavailable = createHarness({
      FAKE_PROBE: 'unavailable',
      FAKE_REASON: 'Antigravity SDK is not installed.',
    });
    await expect(unavailable.service.isInstalled()).resolves.toBe(false);
    await expect(unavailable.service.getVersion()).resolves.toBeNull();
    await expect(unavailable.service.detectInstallation()).resolves.toEqual({
      _tag: 'NotInstalled',
    });

    for (const mode of ['garbage', 'exit'] as const) {
      const { service } = createHarness({ FAKE_PROBE: mode });
      const detection = await service.detectInstallation();
      expect(detection._tag).toBe('DetectionError');
      if (detection._tag !== 'DetectionError') throw new Error('unreachable');
      expect(detection.attempts).toBe(1);
      expect(detection.reason.length).toBeGreaterThan(0);
    }
  });
});

describe('AntigravitySdkAgentService start contract', () => {
  it('refuses Start with the documented message and forks no session when the key is missing', async () => {
    const { fixture, service } = createHarness({ GEMINI_API_KEY: undefined });
    await service.isInstalled();

    await expect(service.spawn(spawnOptions())).rejects.toThrow(MISSING_KEY_MESSAGE);
    expect(sessionCalls(fixture.calls)).toHaveLength(0);
    expect(service.getTrackedProcesses()).toEqual([]);
  });

  it('rejects a prefixed or variant model before spawning', async () => {
    const { fixture, service } = createHarness();

    await expect(
      service.spawn(spawnOptions({ model: 'google/gemini-4-hydrogen' }))
    ).rejects.toThrow('bare SDK ids');
    await expect(service.spawn(spawnOptions({ model: 'gemini-4-hydrogen:high' }))).rejects.toThrow(
      'bare SDK ids'
    );
    await expect(service.spawn(spawnOptions({ model: undefined }))).rejects.toThrow(
      'Harness model is required (antigravity-sdk spawn)'
    );
    expect(fixture.calls).toEqual([]);
  });

  it('starts the sidecar with the role directory, model, system instructions and sanitized environment', async () => {
    const key = 'gemini-key-do-not-log';
    const workingDir = tempDir();
    const systemPrompt = 'You are the builder for this chatroom.\nFollow the handoff contract.';
    const { fixture, service } = createHarness({ FAKE_SECRET: key, GEMINI_API_KEY: key });

    const result = await service.spawn(
      spawnOptions({
        workingDir,
        systemPrompt,
        resolvedConvexUrl: 'http://127.0.0.1:3210',
        deferInitialTurn: true,
      })
    );
    track(service, result.pid);

    expect(sessionCalls(fixture.calls)).toHaveLength(1);
    const call = sessionCalls(fixture.calls)[0];
    expect(call?.cwd).toBe(workingDir);
    expect(call?.args).not.toContain('--probe');
    expect(call?.args.join(' ')).not.toContain(key);
    expect(call?.env.CHATROOM_CONVEX_URL).toBe('http://127.0.0.1:3210');
    expect(call?.env.GIT_EDITOR).toBe('true');
    expect(call?.env.GEMINI_API_KEY).toBe(key);

    // The fixture reports the start frame on stderr before the SpawnResult
    // subscribers exist, so its raw diagnostics are the observable record.
    await waitUntil(
      () => fixture.stderrLines.some((line) => line.includes('fixture:start ')),
      5000,
      'the fixture start diagnostic'
    );
    const startLine = fixture.stderrLines.find((line) => line.includes('fixture:start ')) ?? '';
    expect(startLine).toContain(`model=${MODEL}`);
    expect(startLine).toContain(`system=${systemPrompt.length}`);
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:secret-leak'))).toEqual([]);
  });

  it('strips CHATROOM_CONVEX_URL for a production resolved URL', async () => {
    const { fixture, service } = createHarness();

    const result = await service.spawn(
      spawnOptions({
        resolvedConvexUrl: 'https://chatroom-cloud.duskfare.com',
        deferInitialTurn: true,
      })
    );
    track(service, result.pid);

    const call = sessionCalls(fixture.calls)[0];
    expect(call?.env).not.toHaveProperty('CHATROOM_CONVEX_URL');
  });
});

describe('AntigravitySdkAgentService turns', () => {
  it('defers the initial turn and sends the first injected prompt only', async () => {
    const { fixture, service } = createHarness();
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:turn'))).toEqual([]);
    expect(collected.turnResults).toHaveLength(0);

    await service.resumeTurn(result.pid, 'first injected task');
    await waitUntil(
      () => collected.turnResults.length === 1,
      5000,
      'the first injected turn result'
    );
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:turn'))).toEqual([
      'fixture:turn 1',
    ]);

    await service.resumeTurn(result.pid, 'second injected task');
    await waitUntil(
      () => collected.turnResults.length === 2,
      5000,
      'the second injected turn result'
    );
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:turn'))).toEqual([
      'fixture:turn 1',
      'fixture:turn 2',
    ]);
  });

  it('runs exactly one turn for a non-deferred caller and refuses an overtaking resume', async () => {
    const { fixture, service } = createHarness();
    const result = await service.spawn(
      spawnOptions({ prompt: createSpawnPrompt('distinctive bootstrap prompt') })
    );
    track(service, result.pid);
    const collected = collect(result);

    await expect(service.resumeTurn(result.pid, 'overtaking prompt')).rejects.toThrow(
      'The Antigravity session is busy.'
    );
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the bootstrap turn result');
    expect(collected.turnResults[0]?.status).toBe('completed');
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:turn'))).toEqual([
      'fixture:turn 1',
    ]);
  });

  it('delivers two injected turns on one PID with one completion, one legacy end and one first-progress signal each', async () => {
    const { fixture, service } = createHarness();
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'turn one');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'turn one completion');
    expect(collected.turnResults[0]?.status).toBe('completed');
    expect(collected.agentEnds).toBe(1);
    expect(collected.assistantText).toBe('Hello');
    expect(collected.firstProgress).toBe(1);
    expect(collected.logLines.some((line) => line.includes('thinking] Planning.'))).toBe(true);
    expect(collected.logLines.some((line) => line.includes('tool: run_command'))).toBe(true);
    expect(collected.logLines.some((line) => line.includes('usage] promptTokens=11'))).toBe(true);
    expect(collected.logLines.some((line) => line.includes('text] Hello'))).toBe(true);
    expect(service.isAlive(result.pid)).toBe(true);

    await service.resumeTurn(result.pid, 'turn two');
    await waitUntil(() => collected.turnResults.length === 2, 5000, 'turn two completion');
    expect(collected.turnResults[1]?.status).toBe('completed');
    expect(collected.agentEnds).toBe(2);
    expect(collected.firstProgress).toBe(2);
    expect(service.isAlive(result.pid)).toBe(true);
    expect(service.getTrackedProcesses().map((entry) => entry.pid)).toEqual([result.pid]);
    expect(fixture.stderrLines.filter((line) => line.includes('fixture:turn'))).toEqual([
      'fixture:turn 1',
      'fixture:turn 2',
    ]);
  });

  it('treats a same-read ACK and terminal as one completed turn', async () => {
    const { service } = createHarness({ FAKE_TURN: 'fast-complete' });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'fast turn');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the fast completion');
    // Give a stray second terminal or a stuck busy flag a chance to appear.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(collected.turnResults).toHaveLength(1);
    expect(collected.turnResults[0]?.status).toBe('completed');
    expect(collected.agentEnds).toBe(1);

    await service.resumeTurn(result.pid, 'second fast turn');
    await waitUntil(() => collected.turnResults.length === 2, 5000, 'the second fast completion');
  });

  it('classifies a quota failure as provider_quota and keeps the session usable', async () => {
    const { service } = createHarness({ FAKE_TURN: 'post-ack-fail' });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'quota turn');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the quota failure');
    expect(collected.turnResults[0]?.status).toBe('failed');
    expect(collected.turnResults[0]?.error ?? '').toMatch(/quota/i);
    expect(
      collected.logLines.some((line) => /agent_end\] reason: provider_quota$/.test(line))
    ).toBe(true);

    await expect(service.resumeTurn(result.pid, 'retry after quota')).resolves.toBeUndefined();
    await waitUntil(() => collected.turnResults.length === 2, 5000, 'the retried turn terminal');
  });

  it('maps other budget stops to a plain failed turn', async () => {
    const { service } = createHarness({
      FAKE_TURN: 'stop-reason',
      FAKE_STOP_REASON: 'MAX_TOTAL_TOKENS_EXCEEDED',
      FAKE_ERROR_KIND: 'budget',
    });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'budget turn');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the budget failure');
    expect(collected.turnResults[0]?.status).toBe('failed');
    expect(collected.logLines.filter((line) => line.includes('provider_'))).toEqual([]);
  });

  it('keeps the credential out of the log lines for a provider failure', async () => {
    const secret = 'gemini-key-in-room-log';
    const { service } = createHarness({
      FAKE_SECRET: secret,
      GEMINI_API_KEY: secret,
      FAKE_TURN: 'secret-error',
    });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'x');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the failed turn');
    expect(collected.logLines.some((line) => line.includes('run-error'))).toBe(true);
    expect(collected.logLines.some((line) => line.includes('[redacted]'))).toBe(true);
    for (const line of collected.logLines) expect(line).not.toContain(secret);
  });

  it('rejects a pre-ACK turn failure without publishing a completion', async () => {
    const { service } = createHarness({ FAKE_TURN: 'busy' });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await expect(service.resumeTurn(result.pid, 'busy turn')).rejects.toThrow('busy');
    // Give a stray completion a chance to appear before asserting there is none.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(collected.turnResults).toEqual([]);
    expect(collected.agentEnds).toBe(0);
    // A busy rejection is not a fault: the session keeps serving.
    await expect(service.resumeTurn(result.pid, 'still busy')).rejects.toThrow('busy');
  });

  it('keeps the session after an isolated execution failure the sidecar reports usable', async () => {
    const { service } = createHarness({
      FAKE_TURN: 'failed-terminal',
      FAKE_ERROR_KIND: 'execution',
      FAKE_SESSION_USABLE: '1',
    });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'tool failed');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the failed turn');
    expect(collected.turnResults[0]?.status).toBe('failed');
    expect(collected.exits).toEqual([]);
    await expect(service.resumeTurn(result.pid, 'next turn')).resolves.toBeUndefined();
    await waitUntil(() => collected.turnResults.length === 2, 5000, 'the second terminal');
  });

  it('closes the session when an execution failure leaves it unusable', async () => {
    const { service } = createHarness({
      FAKE_TURN: 'failed-terminal',
      FAKE_ERROR_KIND: 'execution',
      FAKE_SESSION_USABLE: '0',
    });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'runtime died');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the failed turn');
    expect(collected.turnResults[0]?.status).toBe('failed');
    await waitUntil(() => collected.exits.length === 1, 5000, 'the sidecar exit');
    await expect(service.resumeTurn(result.pid, 'next turn')).rejects.toThrow();
  });
});

describe('AntigravitySdkAgentService stop and exit', () => {
  it('reports an aborted turn and reaps the group on stop', async () => {
    const { fixture, service } = createHarness({ FAKE_TURN: 'startup-interrupt' });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'a turn that never settles');
    await waitUntil(
      () => fixture.stderrLines.some((line) => line.includes('fixture:startup-pending')),
      5000,
      'the pending fixture turn'
    );

    const startedAt = Date.now();
    await service.stop(result.pid);
    const elapsed = Date.now() - startedAt;

    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the aborted terminal');
    expect(collected.turnResults[0]?.status).toBe('aborted');
    await waitUntil(() => collected.exits.length === 1, 5000, 'the exit notification');
    expect(collected.exits).toHaveLength(1);
    expect(service.isAlive(result.pid)).toBe(false);
    expect(service.getTrackedProcesses()).toEqual([]);
    expect(elapsed).toBeLessThan(8000);
  });

  it('reports a mid-turn process exit as process_exited with the real code', async () => {
    const { service } = createHarness({ FAKE_TURN: 'exit-mid-turn' });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    const collected = collect(result);

    await service.resumeTurn(result.pid, 'a turn that kills the sidecar');
    await waitUntil(() => collected.turnResults.length === 1, 5000, 'the process_exited terminal');
    expect(collected.turnResults[0]?.status).toBe('process_exited');
    await waitUntil(() => collected.exits.length === 1, 5000, 'the exit notification');
    expect(collected.exits[0]).toEqual({ code: 4, signal: null });
  });

  it('replays an exit to a subscriber that attaches after the process died', async () => {
    const { service } = createHarness({ FAKE_TURN: 'exit-mid-turn' });
    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    const turnResults: TurnCompletionResult[] = [];
    result.onTurnResult?.((terminal) => turnResults.push(terminal));

    await service.resumeTurn(result.pid, 'a turn that kills the sidecar');
    await waitUntil(() => turnResults.length === 1, 5000, 'the process_exited terminal');
    expect(turnResults[0]?.status).toBe('process_exited');

    const exits: { code: number | null; signal: string | null }[] = [];
    result.onExit?.((info) => exits.push({ code: info.code, signal: info.signal }));
    await waitUntil(() => exits.length === 1, 5000, 'the replayed exit');
    expect(exits[0]).toEqual({ code: 4, signal: null });
  });

  it('rejects a resume for an unknown PID and for a stopped session', async () => {
    const { service } = createHarness();
    await expect(service.resumeTurn(999_999, 'x')).rejects.toThrow(/No antigravity-sdk session/);

    const result = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, result.pid);
    await service.stop(result.pid);
    await expect(service.resumeTurn(result.pid, 'x')).rejects.toThrow();
  });

  it('stops a persisted group that has no live session handle', async () => {
    const { service } = createHarness();
    const child = spawn(process.execPath, [ANTIGRAVITY_FIXTURE_PATH], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: antigravityFixtureEnv(),
    });
    looseChildren.push(child);
    const pid = child.pid;
    expect(pid).toBeDefined();

    await waitUntil(
      () => {
        try {
          process.kill(-(pid ?? 0), 0);
          return true;
        } catch {
          return false;
        }
      },
      5000,
      'the detached fixture process group'
    );

    await service.stop(pid ?? 0);

    expect(() => process.kill(-(pid ?? 0), 0)).toThrow();
    expect(service.isAlive(pid ?? 0)).toBe(false);
  });

  it('uses a fresh correlation id and process for a relaunch', async () => {
    const { service } = createHarness();
    const first = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    const firstPid = first.pid;
    const firstSessionId = first.harnessSessionId;
    await service.stop(firstPid);

    const second = await service.spawn(spawnOptions({ deferInitialTurn: true }));
    track(service, second.pid);

    expect(second.pid).not.toBe(firstPid);
    expect(second.harnessSessionId).toBeDefined();
    expect(firstSessionId).toBeDefined();
    expect(second.harnessSessionId).not.toBe(firstSessionId);
  });
});
