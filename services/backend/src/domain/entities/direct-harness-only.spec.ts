import { describe, expect, test } from 'vitest';

import { directHarnessOnlyInstalledNotice, filterDirectHarnessOnlyHarnesses } from './agent';

describe('filterDirectHarnessOnlyHarnesses', () => {
  test('keeps only the main-room-excluded harnesses in input order', () => {
    expect(filterDirectHarnessOnlyHarnesses(['cursor-sdk', 'deepseek-sdk', 'pi-sdk'])).toEqual([
      'deepseek-sdk',
    ]);
  });

  test('returns an empty list when no excluded harness is reported', () => {
    expect(filterDirectHarnessOnlyHarnesses(['cursor-sdk'])).toEqual([]);
    expect(filterDirectHarnessOnlyHarnesses([])).toEqual([]);
  });
});

describe('directHarnessOnlyInstalledNotice', () => {
  test('names one harness on this machine', () => {
    expect(directHarnessOnlyInstalledNotice(['DeepSeek (SDK)'])).toBe(
      'DeepSeek (SDK) is installed on this machine and is available for direct-harness sessions only.'
    );
  });

  test('names one harness on a named machine', () => {
    expect(directHarnessOnlyInstalledNotice(['DeepSeek (SDK)'], 'dev-mac')).toBe(
      'DeepSeek (SDK) is installed on dev-mac and is available for direct-harness sessions only.'
    );
  });

  test('uses are for more than one harness', () => {
    expect(directHarnessOnlyInstalledNotice(['A (SDK)', 'B (SDK)'])).toBe(
      'A (SDK), B (SDK) are installed on this machine and are available for direct-harness sessions only.'
    );
  });
});
