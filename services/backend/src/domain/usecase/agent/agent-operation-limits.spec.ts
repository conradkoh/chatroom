/**
 * Pins the room-operation pair-budget contract and the pair-budget error text.
 *
 * The handler proof that each limit throws before any write lives in
 * `convex/applyToMachine.spec.ts` and the other room-operation specs.
 */

import { ConvexError } from 'convex/values';
import { describe, expect, test } from 'vitest';

import { assertPairBudget } from './agent-operation-limits';

function errorDataOf(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return (error as ConvexError).data;
  }
  throw new Error('Expected the call to throw');
}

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
