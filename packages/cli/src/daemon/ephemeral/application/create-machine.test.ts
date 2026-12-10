import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { credentialPath, statePath } from '../paths.js';
import { createMachine } from './create-machine.js';
import { FleetCauseError } from '../runtime/errors.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { readFleetState } from '../state/state-store.js';

const IMAGE = 'chatroom-ephemeral:1.0.0';

async function captureFailure(promise: Promise<unknown>): Promise<FleetCauseError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FleetCauseError);
    return error as FleetCauseError;
  }
  throw new Error('Expected the operation to fail');
}

describe('createMachine', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-create-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('fails before create when the image is missing', async () => {
    const runtime = new FakeContainerRuntime({ imageAvailable: false });
    const failure = await captureFailure(
      createMachine({ runtime, homeDir: home }, { image: IMAGE, type: 'docker' })
    );
    expect(failure.cause).toBe('image-missing');
    expect(failure.hints[0]).toContain('ephemeral:image');
    expect(runtime.events).toEqual([]);
  });

  it('creates the credential path before create and mints the value before start', async () => {
    const atCreate = { regularFile: false, value: 'not-read' };
    const atStart = { regularFile: false, value: '' };
    const runtime = new FakeContainerRuntime({
      beforeCreate: async (input) => {
        const info = await stat(input.credential.hostPath);
        atCreate.regularFile = info.isFile();
        atCreate.value = (await readFile(input.credential.hostPath, 'utf8')).trim();
      },
      beforeStart: async (machine) => {
        const path = machine.credentialHostPath ?? '';
        const info = await stat(path);
        atStart.regularFile = info.isFile();
        atStart.value = (await readFile(path, 'utf8')).trim();
      },
    });

    const view = await createMachine({ runtime, homeDir: home }, { image: IMAGE, type: 'docker' });

    expect(view.state).toBe('running');
    expect(view.image).toBe(IMAGE);
    expect(view.runtimeId).toBe('machine-0000');
    expect(view.machineId).toBe('machine-0000');
    expect(runtime.events.slice(0, 3)).toEqual(['create', 'start', 'execProbe']);
    // Docker accepts a missing source at create and makes a directory at start,
    // so the path must exist at create time.
    expect(atCreate.regularFile).toBe(true);
    expect(atCreate.value).toBe('');
    // The credential value is minted after create and before start.
    expect(atStart.regularFile).toBe(true);
    expect(atStart.value.length).toBeGreaterThan(0);

    const hostPath = runtime.createInputs[0]?.credential.hostPath ?? '';
    expect(hostPath).toContain(join('.chatroom', 'fleet', 'credentials'));
    expect((await stat(hostPath)).mode & 0o777).toBe(0o600);

    const { state } = await readFleetState(home);
    expect(state.machines[view.runtimeId]?.recordedState).toBe('running');
    expect(state.machines[view.runtimeId]?.image).toBe(IMAGE);
  });

  it('removes the machine and credential when the handshake times out', async () => {
    const runtime = new FakeContainerRuntime({
      probe: () => {
        throw new Error('probe not ready');
      },
    });

    const failure = await captureFailure(
      createMachine(
        { runtime, homeDir: home },
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 20, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('handshake-timeout');
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);
    expect((await readFleetState(home)).state.machines).toEqual({});

    const hostPath = runtime.createInputs[0]?.credential.hostPath ?? '';
    await expect(stat(hostPath)).rejects.toThrow();
  });

  it('rejects a probe that answers with a different credential and cleans up', async () => {
    const runtime = new FakeContainerRuntime({
      probe: () => ({
        stdout: `${JSON.stringify({ v: 1, credential: 'someone-else', version: '1.0.0', pong: true })}\n`,
        stderr: '',
      }),
    });

    const failure = await captureFailure(
      createMachine(
        { runtime, homeDir: home },
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 200, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('rejected-handshake');
    expect(runtime.machines.size).toBe(0);
  });

  it('removes the machine and credential when the record write fails', async () => {
    const runtime = new FakeContainerRuntime({
      beforeStart: async () => {
        // Make the atomic rename fail after the handshake succeeds.
        await rm(statePath(home), { force: true });
        await mkdir(statePath(home), { recursive: true });
      },
    });

    const failure = await captureFailure(
      createMachine({ runtime, homeDir: home }, { image: IMAGE, type: 'docker' })
    );

    expect(failure.cause).toBe('state-unreadable');
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);

    const hostPath = runtime.createInputs[0]?.credential.hostPath ?? '';
    await expect(stat(hostPath)).rejects.toThrow();
  });

  it('never starts the machine when the credential path is not a regular file', async () => {
    let started = false;
    const runtime = new FakeContainerRuntime({
      beforeStart: () => {
        started = true;
        return Promise.resolve();
      },
    });

    const originalCreate = runtime.create.bind(runtime);
    runtime.create = async (input) => {
      const result = await originalCreate(input);
      // Replace the prepared file with a directory: the path is no longer a
      // regular file, so the credential can never be written or started.
      await rm(input.credential.hostPath, { force: true });
      await mkdir(input.credential.hostPath, { recursive: true });
      return result;
    };

    const failure = await captureFailure(
      createMachine({ runtime, homeDir: home }, { image: IMAGE, type: 'docker' })
    );

    expect(failure.cause).toBe('state-unreadable');
    expect(started).toBe(false);
    expect(runtime.machines.size).toBe(0);
    expect(credentialPath('unused', home)).toContain('.token');
  });

  it('retries a probe that reports an unreadable credential until the credential is visible', async () => {
    let probes = 0;
    const runtime = new FakeContainerRuntime({
      probe: async (machine) => {
        probes += 1;
        if (probes === 1) {
          return { stdout: '{"v":1,"error":"credential-unreadable"}\n', stderr: '' };
        }
        const credential = (await readFile(machine.credentialHostPath ?? '', 'utf8')).trim();
        return {
          stdout: `${JSON.stringify({ v: 1, credential, version: '1.0.0', pong: true })}\n`,
          stderr: '',
        };
      },
    });

    const view = await createMachine(
      { runtime, homeDir: home },
      { image: IMAGE, type: 'docker' },
      { handshakeTimeoutMs: 200, pollIntervalMs: 5 }
    );

    expect(probes).toBe(2);
    expect(view.state).toBe('running');
    expect((await readFleetState(home)).state.machines[view.runtimeId]?.recordedState).toBe(
      'running'
    );
    expect(runtime.machines.size).toBe(1);
  });

  it('times out and cleans up when every probe reports an unreadable credential', async () => {
    const warnings: string[] = [];
    const runtime = new FakeContainerRuntime({
      probe: () => ({ stdout: '{"v":1,"error":"credential-unreadable"}\n', stderr: '' }),
    });

    const failure = await captureFailure(
      createMachine(
        { runtime, homeDir: home, warn: (message) => warnings.push(message) },
        { image: IMAGE, type: 'docker' },
        { handshakeTimeoutMs: 50, pollIntervalMs: 5 }
      )
    );

    expect(failure.cause).toBe('handshake-timeout');
    expect(warnings).toEqual([
      'The probe in the ephemeral machine reported: credential-unreadable',
    ]);
    expect(runtime.events).toContain('remove');
    expect(runtime.machines.size).toBe(0);
    expect((await readFleetState(home)).state.machines).toEqual({});

    const hostPath = runtime.createInputs[0]?.credential.hostPath ?? '';
    await expect(stat(hostPath)).rejects.toThrow();
  });

  it('queues one mirror upsert after the local record is durable', async () => {
    const runtime = new FakeContainerRuntime();
    const upserts: { machineId: string; payload: { fleetState: string } }[] = [];
    const deletes: string[] = [];

    const view = await createMachine(
      {
        runtime,
        homeDir: home,
        sync: {
          enqueueUpsert: async (machineId, payload) => {
            // The record must already exist when the mirror write is queued.
            const { state } = await readFleetState(home);
            expect(state.machines[machineId]?.credentialId).toBeTruthy();
            upserts.push({ machineId, payload });
          },
          enqueueDelete: async (machineId) => {
            deletes.push(machineId);
            return { status: 'pending' };
          },
        },
      },
      { image: IMAGE, type: 'docker' }
    );

    expect(upserts).toHaveLength(1);
    expect(upserts[0]?.machineId).toBe(view.machineId);
    expect(upserts[0]?.payload.fleetState).toBe('running');
    expect(deletes).toEqual([]);
  });

  it('still succeeds when the mirror queue fails', async () => {
    const warnings: string[] = [];

    const view = await createMachine(
      {
        runtime: new FakeContainerRuntime(),
        homeDir: home,
        warn: (message) => warnings.push(message),
        sync: {
          enqueueUpsert: async () => {
            throw new Error('outbox unavailable');
          },
          enqueueDelete: async () => ({ status: 'pending' as const }),
        },
      },
      { image: IMAGE, type: 'docker' }
    );

    expect(view.state).toBe('running');
    expect((await readFleetState(home)).state.machines[view.runtimeId]?.recordedState).toBe(
      'running'
    );
    expect(warnings.some((warning) => warning.includes('outbox unavailable'))).toBe(true);
  });
});
