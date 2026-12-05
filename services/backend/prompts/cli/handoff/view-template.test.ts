/** Tests for the pair-keyed view-template renderer. */

import { describe, expect, test } from 'vitest';

import { viewHandoffTemplate } from './view-template';

describe('viewHandoffTemplate — pair', () => {
  test('renders the concise user reply without a mode argument', () => {
    expect(viewHandoffTemplate({ from: 'planner', to: 'user', teamId: 'duo' })).toContain(
      'concise response the user should see'
    );
  });

  test('ignores legacy mode values', () => {
    const withoutMode = viewHandoffTemplate({ from: 'planner', to: 'user', teamId: 'duo' });
    for (const mode of ['chat', 'code', 'anything']) {
      expect(viewHandoffTemplate({ from: 'planner', to: 'user', mode, teamId: 'duo' })).toBe(
        withoutMode
      );
    }
  });

  test('renders one stable body for internal pairs', () => {
    const withoutMode = viewHandoffTemplate({ from: 'planner', to: 'builder', teamId: 'duo' });
    expect(
      viewHandoffTemplate({ from: 'planner', to: 'builder', mode: 'chat', teamId: 'duo' })
    ).toBe(withoutMode);
    expect(
      viewHandoffTemplate({ from: 'planner', to: 'builder', mode: 'code', teamId: 'duo' })
    ).toBe(withoutMode);
  });
});
