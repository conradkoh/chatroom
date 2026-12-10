import {
  EPHEMERAL_START_STEPS,
  stepIndex,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import { describe, expect, it } from 'vitest';

import { transitionsFor } from './progress-mapper.js';
import type { CreateMilestone } from '../application/create-machine.js';

const MILESTONES: CreateMilestone[] = [
  'credentials-preparing',
  'image-ready',
  'container-created',
  'credentials-delivered',
  'container-started',
  'channel-open',
  'registered',
];

describe('transitionsFor', () => {
  it('maps every milestone to the documented transitions', () => {
    expect(transitionsFor('credentials-preparing')).toEqual([]);
    expect(transitionsFor('image-ready')).toEqual([
      { step: 'prepare-image', state: 'succeeded' },
      { step: 'deliver-credentials', state: 'running' },
    ]);
    expect(transitionsFor('container-created', 'machine-1')).toEqual([
      { step: 'deliver-credentials', state: 'running', machineId: 'machine-1' },
    ]);
    expect(transitionsFor('container-created')).toEqual([
      { step: 'deliver-credentials', state: 'running' },
    ]);
    expect(transitionsFor('credentials-delivered')).toEqual([
      { step: 'deliver-credentials', state: 'succeeded' },
      { step: 'create-machine', state: 'running' },
    ]);
    expect(transitionsFor('container-started')).toEqual([
      { step: 'create-machine', state: 'succeeded' },
      { step: 'open-channel', state: 'running' },
    ]);
    expect(transitionsFor('channel-open')).toEqual([
      { step: 'open-channel', state: 'succeeded' },
      { step: 'register-daemon', state: 'running' },
    ]);
    expect(transitionsFor('registered')).toEqual([{ step: 'register-daemon', state: 'succeeded' }]);
  });

  it('never moves a step backwards across the fixed milestone order', () => {
    const flattened = MILESTONES.flatMap((milestone) => transitionsFor(milestone, 'machine-1'));
    const indices = flattened.map((transition) => stepIndex(transition.step));

    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    expect(new Set(flattened.map((transition) => transition.step))).toEqual(
      new Set(EPHEMERAL_START_STEPS.slice(1))
    );
  });

  it('emits the running and succeeded transitions for every step after the claim', () => {
    const flattened = MILESTONES.flatMap((milestone) => transitionsFor(milestone, 'machine-1'));
    const expected: Record<string, string[]> = {
      'prepare-image': ['succeeded'],
      'deliver-credentials': ['running', 'running', 'succeeded'],
      'create-machine': ['running', 'succeeded'],
      'open-channel': ['running', 'succeeded'],
      'register-daemon': ['running', 'succeeded'],
    };
    for (const step of EPHEMERAL_START_STEPS.slice(1)) {
      const states = flattened
        .filter((transition) => transition.step === step)
        .map((transition) => transition.state);
      expect(states).toEqual(expected[step]);
    }
  });
});
