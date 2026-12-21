/**
 * Pins the apply-to-machine budget contract and the pair-budget error text.
 *
 * The handler proof that each limit throws before any write lives in
 * `convex/applyToMachine.spec.ts`.
 */

import { ConvexError } from 'convex/values';
import { describe, expect, test } from 'vitest';

import { APPLY_TO_MACHINE_BUDGET, assertPairBudget } from './agent-operation-limits';

function errorDataOf(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return (error as ConvexError).data;
  }
  throw new Error('Expected the call to throw');
}

describe('apply to machine budget', () => {
  test('pins the budget contract', () => {
    expect(APPLY_TO_MACHINE_BUDGET).toEqual({
      workspaceScan: 1000,
      targets: 32,
      pairs: 128,
      statusRows: 512,
    });
  });
});

describe('pair budget', () => {
  test('accepts a fan-out equal to the pair budget and rejects one more', () => {
    expect(() => assertPairBudget(16, 8)).not.toThrow();
    expect(errorDataOf(() => assertPairBudget(16, 9))).toEqual({
      code: 'AGENT_OPERATION_LIMIT',
      message: 'Agent operation exceeded the workspace × role pair limit; nothing was changed.',
    });
  });

  test('reports the dimension the caller names', () => {
    expect(errorDataOf(() => assertPairBudget(9, 15, 'target × role pair'))).toEqual({
      code: 'AGENT_OPERATION_LIMIT',
      message: 'Agent operation exceeded the target × role pair limit; nothing was changed.',
    });
  });
});
