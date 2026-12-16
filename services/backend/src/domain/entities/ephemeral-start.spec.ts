/**
 * Ephemeral start entity — validator sync.
 *
 * The active step and error tuples are stored in the schema through Phase 1
 * stored validators that also accept retired literals. An edit to one list
 * alone fails this spec.
 */

import { describe, expect, test } from 'vitest';

import {
  EPHEMERAL_CREDENTIAL_WARNINGS,
  EPHEMERAL_START_ERRORS,
  EPHEMERAL_START_ERROR_MESSAGES,
  EPHEMERAL_START_STEPS,
  EPHEMERAL_START_TERMINAL_STATUSES,
  LEGACY_EPHEMERAL_START_ERRORS,
  LEGACY_EPHEMERAL_START_STEPS,
  WORKSPACE_CATEGORIES,
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStatusValidator,
  ephemeralStartStepIdValidator,
  ephemeralStartStepStateValidator,
  ephemeralStartStoredErrorValidator,
  ephemeralStartStoredStepIdValidator,
  initialSteps,
  isTerminalStartStatus,
  isTimeError,
  isValidIdempotencyKey,
  requiresFailedStep,
  stepIndex,
} from './ephemeral-start';

function validatorMembers(validator: unknown): string[] {
  return (validator as { members: readonly { value: string }[] }).members.map(
    (member) => member.value
  );
}

describe('ephemeral start literal domains', () => {
  test('active step validator matches the three host-only steps', () => {
    expect(EPHEMERAL_START_STEPS).toEqual(['claim-host', 'copy-workspace', 'register-workspace']);
    expect(validatorMembers(ephemeralStartStepIdValidator)).toEqual([...EPHEMERAL_START_STEPS]);
  });

  test('stored step validator accepts active and legacy literals', () => {
    const stored = validatorMembers(ephemeralStartStoredStepIdValidator);
    for (const step of EPHEMERAL_START_STEPS) expect(stored).toContain(step);
    for (const step of LEGACY_EPHEMERAL_START_STEPS) expect(stored).toContain(step);
    for (const legacy of ['prepare-image', 'deliver-credentials', 'create-machine']) {
      expect(EPHEMERAL_START_STEPS).not.toContain(legacy);
    }
  });

  test('step state validator matches the documented states', () => {
    expect(validatorMembers(ephemeralStartStepStateValidator)).toEqual([
      'pending',
      'running',
      'succeeded',
      'failed',
      'skipped',
    ]);
  });

  test('status validator matches the documented statuses', () => {
    expect(validatorMembers(ephemeralStartStatusValidator)).toEqual([
      'queued',
      'claimed',
      'running',
      'ready',
      'failed',
      'timed_out',
      'cancelled',
    ]);
  });

  test('error validator matches the six active categories', () => {
    expect(validatorMembers(ephemeralStartErrorValidator)).toEqual([...EPHEMERAL_START_ERRORS]);
    expect(EPHEMERAL_START_ERRORS).toHaveLength(6);
    expect(EPHEMERAL_START_ERRORS).toEqual([
      'no-host',
      'host-lost',
      'setup-timeout',
      'workspace-missing',
      'workspace-copy-failed',
      'workspace-register-failed',
    ]);
    // The three workspace categories own no host step.
    expect(WORKSPACE_CATEGORIES).toEqual([
      'workspace-missing',
      'workspace-copy-failed',
      'workspace-register-failed',
    ]);
    for (const category of WORKSPACE_CATEGORIES) {
      expect(requiresFailedStep(category)).toBe(false);
    }
    expect(requiresFailedStep('host-lost')).toBe(true);
  });

  test('stored error validator accepts active and legacy literals', () => {
    const stored = validatorMembers(ephemeralStartStoredErrorValidator);
    for (const category of EPHEMERAL_START_ERRORS) expect(stored).toContain(category);
    for (const category of LEGACY_EPHEMERAL_START_ERRORS) expect(stored).toContain(category);
    for (const legacy of ['image-unavailable', 'docker-unavailable', 'credential-failed']) {
      expect(EPHEMERAL_START_ERRORS).not.toContain(legacy);
    }
  });

  test('every active category has fixed copy', () => {
    for (const category of EPHEMERAL_START_ERRORS) {
      expect(EPHEMERAL_START_ERROR_MESSAGES[category].length).toBeGreaterThan(0);
    }
  });
});

describe('ephemeral credential warnings', () => {
  test('the warning validator matches the four codes', () => {
    expect(validatorMembers(ephemeralCredentialWarningValidator)).toEqual([
      'git-missing',
      'gh-missing',
      'gh-unauthenticated',
      'gh-check-failed',
    ]);
    expect(EPHEMERAL_CREDENTIAL_WARNINGS).toEqual([
      'git-missing',
      'gh-missing',
      'gh-unauthenticated',
      'gh-check-failed',
    ]);
  });
});

describe('ephemeral start pure helpers', () => {
  test('initial steps are the three pending steps in order', () => {
    expect(initialSteps()).toEqual(EPHEMERAL_START_STEPS.map((id) => ({ id, state: 'pending' })));
    expect(initialSteps()).toHaveLength(3);
  });

  test('the step order drives the step index', () => {
    expect(stepIndex('claim-host')).toBe(0);
    expect(stepIndex('copy-workspace')).toBe(1);
    expect(stepIndex('register-workspace')).toBe(2);
  });

  test('terminal statuses are ready, failed, timed out and cancelled', () => {
    expect(EPHEMERAL_START_TERMINAL_STATUSES).toEqual([
      'ready',
      'failed',
      'timed_out',
      'cancelled',
    ]);
    expect(isTerminalStartStatus('queued')).toBe(false);
    expect(isTerminalStartStatus('claimed')).toBe(false);
    expect(isTerminalStartStatus('running')).toBe(false);
    expect(isTerminalStartStatus('ready')).toBe(true);
    expect(isTerminalStartStatus('failed')).toBe(true);
    expect(isTerminalStartStatus('timed_out')).toBe(true);
    expect(isTerminalStartStatus('cancelled')).toBe(true);
  });

  test('time causes are only no-host, host-lost and setup-timeout', () => {
    expect(EPHEMERAL_START_ERRORS.filter(isTimeError)).toEqual([
      'no-host',
      'host-lost',
      'setup-timeout',
    ]);
  });

  test('an idempotency key is 1 to 128 characters', () => {
    expect(isValidIdempotencyKey('')).toBe(false);
    expect(isValidIdempotencyKey('a')).toBe(true);
    expect(isValidIdempotencyKey('a'.repeat(128))).toBe(true);
    expect(isValidIdempotencyKey('a'.repeat(129))).toBe(false);
  });
});
