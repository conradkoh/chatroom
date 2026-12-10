import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveRuntimeId } from './resolve-runtime-id.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { updateFleetState } from '../state/state-store.js';

const FULL_ID = '0123456789abcdef0123456789abcdef';
const SHORT_ID = '0123456789ab';
const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_LABELS = { 'dev.chatroom.fleet.managed': 'true', 'dev.chatroom.fleet.id': 'fleet-1' };

describe('resolveRuntimeId', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-resolve-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('maps a recorded short id to the full runtime id', async () => {
    await updateFleetState((state) => {
      state.machines[FULL_ID] = {
        id: FULL_ID,
        type: 'docker',
        image: IMAGE,
        createdAt: '2026-01-01T00:00:00.000Z',
        recordedState: 'running',
        recordedAt: '2026-01-01T00:00:00.000Z',
        credentialId: 'cred-a',
      };
      return state;
    }, home);

    const resolved = await resolveRuntimeId(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      SHORT_ID
    );
    expect(resolved).toBe(FULL_ID);
  });

  it('finds an orphan by short id without a record', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: FULL_ID,
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: FLEET_LABELS,
    });

    expect(await resolveRuntimeId({ runtime, homeDir: home }, SHORT_ID)).toBe(FULL_ID);
  });

  it('resolves a unique runtime id prefix', async () => {
    const runtime = new FakeContainerRuntime();
    runtime.seed({
      id: FULL_ID,
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      labels: FLEET_LABELS,
    });

    expect(await resolveRuntimeId({ runtime, homeDir: home }, '012345')).toBe(FULL_ID);
  });

  it('returns null for an unknown id', async () => {
    expect(
      await resolveRuntimeId({ runtime: new FakeContainerRuntime(), homeDir: home }, 'missing')
    ).toBeNull();
  });
});
