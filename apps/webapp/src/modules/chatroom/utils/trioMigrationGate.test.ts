import { describe, expect, test } from 'vitest';

import { shouldAutoOpenSetupChecklist, shouldShowSetupHeaderButton } from './trioMigrationGate';

describe('shouldAutoOpenSetupChecklist', () => {
  test.each([
    { offerStatus: 'pending' as const, isSetupMode: true, expected: false },
    { offerStatus: 'pending' as const, isSetupMode: false, expected: false },
    { offerStatus: 'eligible' as const, isSetupMode: true, expected: false },
    { offerStatus: 'eligible' as const, isSetupMode: false, expected: false },
    { offerStatus: 'ineligible' as const, isSetupMode: true, expected: true },
    { offerStatus: 'ineligible' as const, isSetupMode: false, expected: false },
  ])(
    'returns $expected for $offerStatus and setup $isSetupMode',
    ({ offerStatus, isSetupMode, expected }) => {
      expect(shouldAutoOpenSetupChecklist({ offerStatus, isSetupMode })).toBe(expected);
    }
  );
});

describe('shouldShowSetupHeaderButton', () => {
  test.each([
    { offerStatus: 'pending' as const, isSetupMode: true, setupModalOpen: false, expected: false },
    { offerStatus: 'pending' as const, isSetupMode: false, setupModalOpen: true, expected: false },
    { offerStatus: 'pending' as const, isSetupMode: true, setupModalOpen: true, expected: false },
    { offerStatus: 'pending' as const, isSetupMode: false, setupModalOpen: false, expected: false },
    { offerStatus: 'eligible' as const, isSetupMode: true, setupModalOpen: true, expected: false },
    { offerStatus: 'eligible' as const, isSetupMode: false, setupModalOpen: true, expected: false },
    {
      offerStatus: 'ineligible' as const,
      isSetupMode: false,
      setupModalOpen: true,
      expected: false,
    },
    {
      offerStatus: 'ineligible' as const,
      isSetupMode: true,
      setupModalOpen: true,
      expected: false,
    },
    {
      offerStatus: 'eligible' as const,
      isSetupMode: false,
      setupModalOpen: false,
      expected: false,
    },
    {
      offerStatus: 'ineligible' as const,
      isSetupMode: false,
      setupModalOpen: false,
      expected: false,
    },
    { offerStatus: 'eligible' as const, isSetupMode: true, setupModalOpen: false, expected: true },
    {
      offerStatus: 'ineligible' as const,
      isSetupMode: true,
      setupModalOpen: false,
      expected: true,
    },
  ])(
    'returns $expected for $offerStatus, setup $isSetupMode, modal $setupModalOpen',
    ({ offerStatus, isSetupMode, setupModalOpen, expected }) => {
      expect(shouldShowSetupHeaderButton({ offerStatus, isSetupMode, setupModalOpen })).toBe(
        expected
      );
    }
  );
});
