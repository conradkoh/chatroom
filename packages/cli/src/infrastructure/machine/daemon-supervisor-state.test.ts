import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearSupervisorState,
  getDaemonLogPath,
  getStopRequestPath,
  getSupervisorStatePath,
  hasStopRequest,
  isSupervisorAlive,
  readSupervisorState,
  removeStaleStopRequests,
  removeStopRequest,
  writeStopRequest,
  writeSupervisorState,
} from './daemon-supervisor-state.js';
import type { DaemonSupervisorState } from '../../daemon/domain/entities/daemon-supervisor-state.js';
import { getConvexUrl } from '../convex/client.js';

const USER_DIR_ENV = ['HO', 'ME'].join('');

vi.mock('../convex/client.js', () => ({
  getConvexUrl: vi.fn().mockReturnValue('https://chatroom-cloud.duskfare.com'),
}));

function sampleState(overrides: Partial<DaemonSupervisorState> = {}): DaemonSupervisorState {
  return {
    version: 1,
    runId: 'run-1',
    supervisorPid: 5_001,
    supervisorStartMarker: 'Mon Jan 1 00:00:00 2027',
    workerPid: 5_002,
    phase: 'running',
    restartCount: 2,
    lastRestartAt: 1_700_000_000_000,
    consecutiveCrashes: 1,
    maxConsecutiveRestarts: 5,
    lastFailure: { code: 'exited', exitCode: 1, signal: null },
    failure: null,
    updatedAt: 1_700_000_000_500,
    ...overrides,
  };
}

describe('daemon supervisor state', () => {
  let home: string;

  beforeEach(() => {
    vi.mocked(getConvexUrl).mockReturnValue('https://chatroom-cloud.duskfare.com');
    home = mkdtempSync(join(tmpdir(), 'chatroom-supervisor-state-'));
    vi.stubEnv(USER_DIR_ENV, home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('round-trips the supervisor state', () => {
    const state = sampleState();
    writeSupervisorState(state);
    expect(readSupervisorState()).toEqual(state);
    expect(getSupervisorStatePath().startsWith(home)).toBe(true);
    expect(getDaemonLogPath().startsWith(home)).toBe(true);
  });

  it('replaces the state atomically and leaves no temp file', () => {
    writeSupervisorState(sampleState({ restartCount: 1 }));
    writeSupervisorState(sampleState({ restartCount: 3 }));

    expect(readSupervisorState()?.restartCount).toBe(3);
    const files = readdirSync(join(home, '.chatroom'));
    expect(files.some((name) => name.includes('.tmp.'))).toBe(false);
  });

  it('writes the state file with owner-only mode', () => {
    writeSupervisorState(sampleState());
    expect(statSync(getSupervisorStatePath()).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, '.chatroom')).mode & 0o777).toBe(0o700);
  });

  it('writes and removes run-scoped stop requests', () => {
    expect(hasStopRequest('run-1')).toBe(false);
    writeStopRequest('run-1');
    expect(hasStopRequest('run-1')).toBe(true);
    expect(hasStopRequest('run-2')).toBe(false);
    expect(getStopRequestPath('run-1').endsWith('run-1.stop')).toBe(true);
    expect(statSync(getStopRequestPath('run-1')).mode & 0o777).toBe(0o600);

    removeStopRequest('run-1');
    expect(hasStopRequest('run-1')).toBe(false);
  });

  it('removes stale stop requests for every run but keeps the state file', () => {
    writeSupervisorState(sampleState());
    writeStopRequest('run-1');
    writeStopRequest('run-2');
    writeFileSync(join(home, '.chatroom', 'unrelated.txt'), 'x', 'utf-8');

    removeStaleStopRequests();

    expect(hasStopRequest('run-1')).toBe(false);
    expect(hasStopRequest('run-2')).toBe(false);
    expect(existsSync(join(home, '.chatroom', 'unrelated.txt'))).toBe(true);
    expect(readSupervisorState()).not.toBeNull();
  });

  it('clearSupervisorState removes state and stop requests', () => {
    writeSupervisorState(sampleState());
    writeStopRequest('run-1');

    clearSupervisorState();

    expect(readSupervisorState()).toBeNull();
    expect(hasStopRequest('run-1')).toBe(false);
  });

  it('rejects malformed JSON and malformed shapes', () => {
    writeSupervisorState(sampleState());
    writeFileSync(getSupervisorStatePath(), '{not json', 'utf-8');
    expect(readSupervisorState()).toBeNull();

    writeFileSync(
      getSupervisorStatePath(),
      JSON.stringify({ ...sampleState(), version: 2 }),
      'utf-8'
    );
    expect(readSupervisorState()).toBeNull();

    writeFileSync(
      getSupervisorStatePath(),
      JSON.stringify({ ...sampleState(), phase: 'bogus' }),
      'utf-8'
    );
    expect(readSupervisorState()).toBeNull();
  });

  it('reports liveness from the marker probe', () => {
    const state = sampleState();

    expect(
      isSupervisorAlive(state, {
        isAlive: () => true,
        marker: () => state.supervisorStartMarker,
      })
    ).toBe(true);

    expect(
      isSupervisorAlive(state, {
        isAlive: () => true,
        marker: () => 'another start time',
      })
    ).toBe(false);

    expect(
      isSupervisorAlive(state, {
        isAlive: () => false,
        marker: () => null,
      })
    ).toBe(false);
  });

  it('falls back to the liveness check when the marker is null', () => {
    const state = sampleState({ supervisorStartMarker: null });
    expect(isSupervisorAlive(state, { isAlive: () => true, marker: () => null })).toBe(true);
    expect(isSupervisorAlive(state, { isAlive: () => false, marker: () => null })).toBe(false);
  });

  it('serialises the failure record', () => {
    const state = sampleState({
      phase: 'failed',
      failure: { code: 'RESTART_LIMIT_REACHED', detail: 'exit_code=1' },
      workerPid: null,
    });
    writeSupervisorState(state);
    expect(readSupervisorState()?.failure).toEqual({
      code: 'RESTART_LIMIT_REACHED',
      detail: 'exit_code=1',
    });
    expect(readFileSync(getSupervisorStatePath(), 'utf-8')).toContain('RESTART_LIMIT_REACHED');
  });
});
