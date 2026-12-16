import {
  EPHEMERAL_START_STEPS,
  stepIndex,
} from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import { describe, expect, it } from 'vitest';

import { transitionsFor, type HostStartMilestone } from './progress-mapper.js';

const HOST_START_MILESTONES: HostStartMilestone[] = [
  'copy-workspace-running',
  'copy-workspace-succeeded',
  'register-workspace-running',
  'register-workspace-succeeded',
];

describe('transitionsFor', () => {
  it('maps every host milestone to its step transition', () => {
    expect(transitionsFor('copy-workspace-running')).toEqual([
      { step: 'copy-workspace', state: 'running' },
    ]);
    expect(transitionsFor('copy-workspace-succeeded')).toEqual([
      { step: 'copy-workspace', state: 'succeeded' },
    ]);
    expect(transitionsFor('register-workspace-running')).toEqual([
      { step: 'register-workspace', state: 'running' },
    ]);
    expect(transitionsFor('register-workspace-succeeded')).toEqual([
      { step: 'register-workspace', state: 'succeeded' },
    ]);
  });

  it('never moves a step backwards across the host milestone order', () => {
    const flattened = HOST_START_MILESTONES.flatMap((milestone) => transitionsFor(milestone));
    const indices = flattened.map((transition) => stepIndex(transition.step));

    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    expect(new Set(flattened.map((transition) => transition.step))).toEqual(
      new Set(EPHEMERAL_START_STEPS.slice(1))
    );
  });

  it('emits running then succeeded for each host step', () => {
    const flattened = HOST_START_MILESTONES.flatMap((milestone) => transitionsFor(milestone));
    for (const step of EPHEMERAL_START_STEPS.slice(1)) {
      expect(
        flattened
          .filter((transition) => transition.step === step)
          .map((transition) => transition.state)
      ).toEqual(['running', 'succeeded']);
    }
  });
});
