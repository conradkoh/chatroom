import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import type { ContainerIdentity } from './credential-file.js';
import {
  classifyContainerFailure,
  runRegistrationLoop,
  type ContainerBackend,
  type ContainerRegisterInput,
} from './registration.js';

const IDENTITY: ContainerIdentity = {
  credential: 'crm_test-token',
  machineId: 'machine-0001',
  image: 'chatroom-ephemeral:1.0.0',
  createdAt: 1_765_350_000_000,
  convexUrl: 'http://host.docker.internal:3210',
};

interface Call {
  name: string;
  input: unknown;
}

class RecordingBackend implements ContainerBackend {
  readonly calls: Call[] = [];
  /** Errors that the next register calls throw, in order. */
  readonly registerFailures: unknown[] = [];
  registerFailure: unknown = null;
  heartbeatFailure: unknown = null;
  registerAttempts = 0;

  async register(input: ContainerRegisterInput): Promise<unknown> {
    this.registerAttempts += 1;
    this.calls.push({ name: 'register', input });
    const queued = this.registerFailures.shift();
    if (queued !== undefined) throw queued;
    if (this.registerFailure !== null) throw this.registerFailure;
    return undefined;
  }

  async markOnline(input: { sessionId: string; machineId: string }): Promise<unknown> {
    this.calls.push({ name: 'markOnline', input });
    return undefined;
  }

  async markOffline(input: { sessionId: string; machineId: string }): Promise<unknown> {
    this.calls.push({ name: 'markOffline', input });
    return undefined;
  }

  async refreshCapabilities(input: {
    sessionId: string;
    machineId: string;
    availableHarnesses: string[];
  }): Promise<unknown> {
    this.calls.push({ name: 'refreshCapabilities', input });
    return undefined;
  }

  async heartbeat(input: { sessionId: string; machineId: string }): Promise<unknown> {
    this.calls.push({ name: 'heartbeat', input });
    if (this.heartbeatFailure !== null) throw this.heartbeatFailure;
    return undefined;
  }
}

function stopped(): Promise<void> {
  return new Promise(() => undefined);
}

function convexCode(code: string): ConvexError<{ code: string; message: string }> {
  return new ConvexError({ code, message: code });
}

describe('classifyContainerFailure', () => {
  it('treats revoked credentials and foreign ids as terminal', () => {
    expect(classifyContainerFailure(convexCode('NOT_AUTHENTICATED'))).toBe('revoked');
    expect(classifyContainerFailure(convexCode('NOT_AUTHORIZED_MACHINE'))).toBe('revoked');
  });

  it('treats a deletion and a type conflict as terminal', () => {
    expect(classifyContainerFailure(convexCode('MACHINE_DELETION_IN_PROGRESS'))).toBe('deleting');
    expect(classifyContainerFailure(convexCode('MACHINE_TYPE_CONFLICT'))).toBe('deleting');
  });

  it('retries a network or unknown failure', () => {
    expect(classifyContainerFailure(new Error('fetch failed'))).toBe('retry');
    expect(classifyContainerFailure(convexCode('VALIDATION_ERROR'))).toBe('retry');
  });
});

describe('runRegistrationLoop', () => {
  it('registers, marks online, reports capabilities and heartbeats in order', async () => {
    const backend = new RecordingBackend();
    let stop!: () => void;
    const stopSignal = new Promise<void>((resolve) => {
      stop = resolve;
    });

    const loop = runRegistrationLoop({
      identity: IDENTITY,
      backend,
      hostname: 'ephemeral-machine-0001',
      os: 'linux',
      stopSignal,
      availableHarnesses: [],
      heartbeatIntervalMs: 5,
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    stop();
    await expect(loop).resolves.toBe('stopped');

    expect(backend.calls[0]).toEqual({
      name: 'register',
      input: {
        sessionId: 'crm_test-token',
        machineId: 'machine-0001',
        hostname: 'ephemeral-machine-0001',
        os: 'linux',
        availableHarnesses: [],
        fleetImage: 'chatroom-ephemeral:1.0.0',
        fleetCreatedAt: 1_765_350_000_000,
      },
    });
    expect(backend.calls[1]?.name).toBe('markOnline');
    expect(backend.calls[2]?.name).toBe('refreshCapabilities');
    expect(backend.calls.some((call) => call.name === 'heartbeat')).toBe(true);
    expect(backend.calls.at(-1)?.name).toBe('markOffline');
  });

  it('retries a network failure and recovers without a host action', async () => {
    const backend = new RecordingBackend();
    backend.registerFailures.push(new Error('fetch failed'), new Error('fetch failed'));
    // The first heartbeat after the recovery ends the loop, so the test needs
    // no wall-clock race to observe the retry and the recovery.
    backend.heartbeatFailure = convexCode('NOT_AUTHENTICATED');
    const warnings: string[] = [];

    const loop = runRegistrationLoop({
      identity: IDENTITY,
      backend,
      hostname: 'ephemeral-machine-0001',
      os: 'linux',
      stopSignal: stopped(),
      availableHarnesses: [],
      baseRetryMs: 1,
      maxRetryMs: 1,
      heartbeatIntervalMs: 1,
      warn: (message) => warnings.push(message),
    });

    await expect(loop).resolves.toBe('revoked');
    expect(backend.registerAttempts).toBe(3);
    expect(backend.calls.map((call) => call.name)).toEqual([
      'register',
      'register',
      'register',
      'markOnline',
      'refreshCapabilities',
      'heartbeat',
    ]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('attempt 1');
    expect(warnings[1]).toContain('attempt 2');
  });

  it('stops without retrying when the credential is revoked', async () => {
    const backend = new RecordingBackend();
    backend.registerFailure = convexCode('NOT_AUTHENTICATED');

    const outcome = await runRegistrationLoop({
      identity: IDENTITY,
      backend,
      hostname: 'ephemeral-machine-0001',
      os: 'linux',
      stopSignal: stopped(),
      availableHarnesses: [],
      baseRetryMs: 1,
    });

    expect(outcome).toBe('revoked');
    expect(backend.registerAttempts).toBe(1);
    expect(backend.calls.map((call) => call.name)).toEqual(['register']);
  });

  it('stops without retrying when the machine is being deleted', async () => {
    const backend = new RecordingBackend();
    backend.registerFailure = convexCode('MACHINE_DELETION_IN_PROGRESS');

    const outcome = await runRegistrationLoop({
      identity: IDENTITY,
      backend,
      hostname: 'ephemeral-machine-0001',
      os: 'linux',
      stopSignal: stopped(),
      availableHarnesses: [],
      baseRetryMs: 1,
    });

    expect(outcome).toBe('deleting');
    expect(backend.registerAttempts).toBe(1);
  });

  it('stops during the first backoff delay without marking a row offline', async () => {
    const backend = new RecordingBackend();
    backend.registerFailure = new Error('fetch failed');
    let stop!: () => void;
    const stopSignal = new Promise<void>((resolve) => {
      stop = resolve;
    });

    const loop = runRegistrationLoop({
      identity: IDENTITY,
      backend,
      hostname: 'ephemeral-machine-0001',
      os: 'linux',
      stopSignal,
      availableHarnesses: [],
      baseRetryMs: 5_000,
    });

    setTimeout(stop, 10);
    await expect(loop).resolves.toBe('stopped');
    expect(backend.calls.map((call) => call.name)).toEqual(['register']);
  });
});
