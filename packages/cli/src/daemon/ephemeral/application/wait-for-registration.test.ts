import { describe, expect, it } from 'vitest';

import { waitForRegistration } from './wait-for-registration.js';
import type { RegistrationProbe } from './wait-for-registration.js';
import { FleetCauseError } from '../runtime/errors.js';

function clock() {
  let time = 0;
  return {
    now: (): number => time,
    sleep: async (ms: number): Promise<void> => {
      time += ms;
    },
    at: (): number => time,
  };
}

describe('waitForRegistration', () => {
  it('returns when the probe reports the machine online', async () => {
    const answers = [false, false, true];
    const probe: RegistrationProbe = {
      isConnected: async () => answers.shift() ?? true,
      machineExists: async () => true,
    };
    const fake = clock();
    const polls: string[] = [];

    await waitForRegistration(
      {
        isConnected: async (machineId) => {
          polls.push(machineId);
          return await probe.isConnected(machineId);
        },
        machineExists: async () => true,
      },
      'machine-0001',
      { timeoutMs: 100, pollIntervalMs: 10, now: fake.now, sleep: fake.sleep }
    );

    expect(polls).toEqual(['machine-0001', 'machine-0001', 'machine-0001']);
    expect(fake.at()).toBe(20);
  });

  it('fails with registration-timeout when the deadline passes', async () => {
    const fake = clock();
    const probe: RegistrationProbe = {
      isConnected: async () => false,
      machineExists: async () => true,
    };

    const failure = await waitForRegistration(probe, 'machine-0001', {
      timeoutMs: 50,
      pollIntervalMs: 10,
      now: fake.now,
      sleep: fake.sleep,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FleetCauseError);
    const error = failure as FleetCauseError;
    expect(error.cause).toBe('registration-timeout');
    expect(error.message).toContain('within 1 second.');
    expect(error.hints.length).toBeGreaterThan(0);
  });

  it('pluralises a timeout of more than one second', async () => {
    const probe: RegistrationProbe = {
      isConnected: async () => false,
      machineExists: async () => true,
    };
    const fake = clock();
    const failure = await waitForRegistration(probe, 'machine-0001', {
      timeoutMs: 2_000,
      pollIntervalMs: 1_000,
      now: fake.now,
      sleep: fake.sleep,
    }).catch((error: unknown) => error);

    expect((failure as FleetCauseError).message).toContain('within 2 seconds.');
  });

  it('fails on the first call when the timeout is zero', async () => {
    const probe: RegistrationProbe = {
      isConnected: async () => false,
      machineExists: async () => true,
    };
    await expect(
      waitForRegistration(probe, 'machine-0001', {
        timeoutMs: 0,
        pollIntervalMs: 10,
        now: () => 0,
        sleep: async () => undefined,
      })
    ).rejects.toMatchObject({ cause: 'registration-timeout' });
  });
});
