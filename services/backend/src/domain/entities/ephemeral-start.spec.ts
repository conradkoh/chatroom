/**
 * Ephemeral start entity — validator sync.
 *
 * The step, state, status and error tuples are stored in the schema, so the
 * validator members are pinned against the source schema by hand. An edit to
 * one list alone fails this spec.
 */

import { describe, expect, test } from 'vitest';

import {
  EPHEMERAL_CREDENTIAL_WARNINGS,
  EPHEMERAL_START_ERRORS,
  WORKSPACE_CATEGORIES,
  requiresFailedStep,
  EPHEMERAL_START_ERROR_MESSAGES,
  EPHEMERAL_START_STEPS,
  EPHEMERAL_START_TERMINAL_STATUSES,
  ephemeralCredentialWarningValidator,
  ephemeralStartErrorValidator,
  ephemeralStartStatusValidator,
  ephemeralStartStepIdValidator,
  ephemeralStartStepStateValidator,
  initialSteps,
  isTerminalStartStatus,
  isTimeError,
  isValidIdempotencyKey,
  stepIndex,
} from './ephemeral-start';

function validatorMembers(validator: unknown): string[] {
  return (validator as { members: readonly { value: string }[] }).members.map(
    (member) => member.value
  );
}

describe('ephemeral start literal domains', () => {
  test('step validator matches the step tuple', () => {
    expect(validatorMembers(ephemeralStartStepIdValidator)).toEqual([...EPHEMERAL_START_STEPS]);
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

  test('error validator matches the eleven categories', () => {
    expect(validatorMembers(ephemeralStartErrorValidator)).toEqual([...EPHEMERAL_START_ERRORS]);
    expect(EPHEMERAL_START_ERRORS).toHaveLength(11);
    // The two workspace categories own no machine step.
    expect(WORKSPACE_CATEGORIES).toEqual(['workspace-missing', 'workspace-copy-failed']);
    for (const category of WORKSPACE_CATEGORIES) {
      expect(requiresFailedStep(category)).toBe(false);
    }
    expect(requiresFailedStep('image-unavailable')).toBe(true);
  });

  test('every category has fixed copy', () => {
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
  test('initial steps are the six pending steps in order', () => {
    expect(initialSteps()).toEqual(EPHEMERAL_START_STEPS.map((id) => ({ id, state: 'pending' })));
  });

  test('the step order drives the step index', () => {
    expect(stepIndex('claim-host')).toBe(0);
    expect(stepIndex('prepare-image')).toBe(1);
    expect(stepIndex('register-daemon')).toBe(5);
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
