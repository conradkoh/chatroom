import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveRuntimeId } from './resolve-runtime-id.js';
import { FleetCauseError } from '../runtime/errors.js';
import { FakeContainerRuntime, fakeFleetLabels } from '../runtime/fake-container-runtime.js';
import { updateFleetState } from '../state/state-store.js';

const FULL_ID = '0123456789abcdef0123456789abcdef';
const SHORT_ID = '0123456789ab';
const SIBLING_ID = '0123456789abfedcba9876543210fe';
const IMAGE = 'chatroom-ephemeral:1.0.0';
const FLEET_ID = 'fleet-1';

async function seedRecord(home: string, id: string): Promise<void> {
  await updateFleetState((state) => {
    state.machines[id] = {
      id,
      type: 'docker',
      image: IMAGE,
      createdAt: '2026-01-01T00:00:00.000Z',
      recordedState: 'running',
      recordedAt: '2026-01-01T00:00:00.000Z',
      credentialId: `credential-${id}`,
    };
    return state;
  }, home);
}

function seedRuntime(runtime: FakeContainerRuntime, id: string, fleetId = FLEET_ID): void {
  runtime.seed({
    id,
    image: IMAGE,
    createdAt: '2026-01-01T00:00:00.000Z',
    status: 'running',
    labels: fakeFleetLabels(fleetId),
  });
}

describe('resolveRuntimeId', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-resolve-'));
    await updateFleetState((state) => {
      state.fleetId = FLEET_ID;
      return state;
    }, home);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('maps a recorded short id to the full runtime id', async () => {
    await seedRecord(home, FULL_ID);

    const resolved = await resolveRuntimeId(
      { runtime: new FakeContainerRuntime(), homeDir: home },
      SHORT_ID
    );
    expect(resolved).toBe(FULL_ID);
  });

  it('maps the full runtime id to itself', async () => {
    await seedRecord(home, FULL_ID);

    expect(
      await resolveRuntimeId({ runtime: new FakeContainerRuntime(), homeDir: home }, FULL_ID)
    ).toBe(FULL_ID);
  });

  it('finds an orphan by short id without a record', async () => {
    const runtime = new FakeContainerRuntime();
    seedRuntime(runtime, FULL_ID);

    expect(await resolveRuntimeId({ runtime, homeDir: home }, SHORT_ID)).toBe(FULL_ID);
  });

  it('resolves a unique runtime id prefix', async () => {
    const runtime = new FakeContainerRuntime();
    seedRuntime(runtime, FULL_ID);

    expect(await resolveRuntimeId({ runtime, homeDir: home }, '012345')).toBe(FULL_ID);
  });

  it('rejects two records that match one prefix before any Docker call', async () => {
    await seedRecord(home, FULL_ID);
    await seedRecord(home, SIBLING_ID);
    const runtime = new FakeContainerRuntime();

    const failure = await resolveRuntimeId({ runtime, homeDir: home }, '0123').catch(
      (error: unknown) => error
    );

    expect(failure).toBeInstanceOf(FleetCauseError);
    expect((failure as FleetCauseError).cause).toBe('unknown-machine');
    expect((failure as Error).message).toBe(
      'More than one ephemeral machine matches 0123. Use a longer id.'
    );
    expect(runtime.events).toEqual([]);
  });

  it('rejects two runtime orphans that match one short id', async () => {
    const runtime = new FakeContainerRuntime();
    seedRuntime(runtime, FULL_ID);
    seedRuntime(runtime, SIBLING_ID);

    const failure = await resolveRuntimeId({ runtime, homeDir: home }, SHORT_ID).catch(
      (error: unknown) => error
    );

    expect((failure as FleetCauseError).cause).toBe('unknown-machine');
    expect((failure as Error).message).toContain('More than one ephemeral machine matches');
  });

  it('returns null for an unknown id', async () => {
    expect(
      await resolveRuntimeId({ runtime: new FakeContainerRuntime(), homeDir: home }, 'missing')
    ).toBeNull();
  });

  it('does not resolve a same-prefix id from another fleet id', async () => {
    const runtime = new FakeContainerRuntime();
    seedRuntime(runtime, SIBLING_ID, 'another-fleet');

    expect(await resolveRuntimeId({ runtime, homeDir: home }, SIBLING_ID)).toBeNull();
  });
});
