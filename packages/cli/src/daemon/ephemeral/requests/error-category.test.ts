import type {
  EphemeralStartError,
  EphemeralStartStepId,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import { describe, expect, it } from 'vitest';

import { FLEET_CAUSES, type FleetCause } from '../protocol.js';
import { categoryFor, defaultFailureFor } from './error-category.js';

const TIME_CAUSES: EphemeralStartError[] = ['no-host', 'host-lost', 'setup-timeout'];

describe('categoryFor', () => {
  it('maps each fixed fleet cause to its category', () => {
    const cases: [FleetCause, EphemeralStartError, EphemeralStartStepId][] = [
      ['image-missing', 'image-unavailable', 'prepare-image'],
      ['image-pull-failed', 'image-unavailable', 'prepare-image'],
      ['docker-unavailable', 'docker-unavailable', 'create-machine'],
      ['docker-socket-denied', 'docker-unavailable', 'create-machine'],
      ['docker-api-error', 'docker-unavailable', 'create-machine'],
      ['handshake-timeout', 'channel-failed', 'open-channel'],
      ['rejected-handshake', 'channel-failed', 'open-channel'],
      ['protocol-error', 'channel-failed', 'open-channel'],
      ['registration-timeout', 'registration-failed', 'register-daemon'],
      ['credential-revoked', 'credential-revoked', 'register-daemon'],
    ];

    for (const [cause, errorCategory, activeStep] of cases) {
      expect(categoryFor({ cause, activeStep })).toEqual({ errorCategory, failedStep: activeStep });
    }
  });

  it('maps a backend failure at the credential step to credential-failed', () => {
    expect(
      categoryFor({ cause: 'backend-unavailable', activeStep: 'deliver-credentials' })
    ).toEqual({ errorCategory: 'credential-failed', failedStep: 'deliver-credentials' });
    expect(categoryFor({ cause: 'state-unreadable', activeStep: 'deliver-credentials' })).toEqual({
      errorCategory: 'credential-failed',
      failedStep: 'deliver-credentials',
    });
  });

  it('maps a backend failure elsewhere to the step default', () => {
    expect(categoryFor({ cause: 'backend-unavailable', activeStep: 'prepare-image' })).toEqual({
      errorCategory: 'image-unavailable',
      failedStep: 'prepare-image',
    });
    expect(categoryFor({ cause: 'state-unreadable', activeStep: 'register-daemon' })).toEqual({
      errorCategory: 'registration-failed',
      failedStep: 'register-daemon',
    });
  });

  it('maps an unknown-machine cause to the step default', () => {
    expect(categoryFor({ cause: 'unknown-machine', activeStep: 'create-machine' })).toEqual({
      errorCategory: 'docker-unavailable',
      failedStep: 'create-machine',
    });
  });

  it('maps a workspace failure with no failed step', () => {
    expect(categoryFor({ cause: 'workspace-missing', activeStep: 'prepare-image' })).toEqual({
      errorCategory: 'workspace-missing',
    });
    expect(categoryFor({ cause: 'workspace-copy-failed', activeStep: 'prepare-image' })).toEqual({
      errorCategory: 'workspace-copy-failed',
    });
  });

  it('never returns a time-based category', () => {
    const causes: readonly FleetCause[] = FLEET_CAUSES;
    const steps = [
      'prepare-image',
      'deliver-credentials',
      'create-machine',
      'open-channel',
      'register-daemon',
    ] as const;

    for (const cause of causes) {
      for (const activeStep of steps) {
        const result = categoryFor({ cause, activeStep });
        expect(TIME_CAUSES).not.toContain(result.errorCategory);
        if (cause === 'workspace-missing' || cause === 'workspace-copy-failed') {
          expect(result.failedStep).toBeUndefined();
        } else {
          expect(result.failedStep).toBe(activeStep);
        }
      }
    }
  });
});

describe('defaultFailureFor', () => {
  it('uses one default per step', () => {
    expect(defaultFailureFor('prepare-image').errorCategory).toBe('image-unavailable');
    expect(defaultFailureFor('deliver-credentials').errorCategory).toBe('credential-failed');
    expect(defaultFailureFor('create-machine').errorCategory).toBe('docker-unavailable');
    expect(defaultFailureFor('open-channel').errorCategory).toBe('channel-failed');
    expect(defaultFailureFor('register-daemon').errorCategory).toBe('registration-failed');
  });
});
