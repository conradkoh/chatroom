import { describe, expect, test } from 'vitest';

import { getSetupDecision } from './setupDecision';

describe('getSetupDecision', () => {
  test.each([
    {
      autoOpenApplied: false,
      isSetupMode: true,
      setupModalOpen: false,
      expected: 'pending' as const,
    },
    {
      autoOpenApplied: false,
      isSetupMode: false,
      setupModalOpen: false,
      expected: 'pending' as const,
    },
    {
      autoOpenApplied: false,
      isSetupMode: true,
      setupModalOpen: true,
      expected: 'pending' as const,
    },
    {
      autoOpenApplied: false,
      isSetupMode: false,
      setupModalOpen: true,
      expected: 'pending' as const,
    },
    {
      autoOpenApplied: true,
      isSetupMode: true,
      setupModalOpen: true,
      expected: 'open' as const,
    },
    {
      autoOpenApplied: true,
      isSetupMode: true,
      setupModalOpen: false,
      expected: 'closed' as const,
    },
    {
      autoOpenApplied: true,
      isSetupMode: false,
      setupModalOpen: true,
      expected: 'closed' as const,
    },
    {
      autoOpenApplied: true,
      isSetupMode: false,
      setupModalOpen: false,
      expected: 'closed' as const,
    },
  ])(
    'returns $expected for applied $autoOpenApplied, setup $isSetupMode, modal $setupModalOpen',
    ({ autoOpenApplied, isSetupMode, setupModalOpen, expected }) => {
      expect(getSetupDecision({ autoOpenApplied, isSetupMode, setupModalOpen })).toBe(expected);
    }
  );
});
