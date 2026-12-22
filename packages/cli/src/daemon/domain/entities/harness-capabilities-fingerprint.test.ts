import { describe, expect, it } from 'vitest';

import { harnessCapabilitiesFingerprint } from './harness-capabilities-fingerprint.js';

const HARNESSES = ['claude-sdk', 'opencode-sdk'];
const VERSIONS = { 'claude-sdk': { version: '0.3.293', major: 0 } };

// The daemon uses this fingerprint to decide whether to push a capability and
// model refresh, so equal inputs must produce one string and any change must
// produce another.
describe('harnessCapabilitiesFingerprint', () => {
  it('is stable for equal harness lists and version records', () => {
    expect(harnessCapabilitiesFingerprint([...HARNESSES], { ...VERSIONS })).toBe(
      harnessCapabilitiesFingerprint(HARNESSES, VERSIONS)
    );
  });

  it('changes when the harness list or the version record changes', () => {
    const before = harnessCapabilitiesFingerprint(HARNESSES, VERSIONS);

    expect(harnessCapabilitiesFingerprint([...HARNESSES, 'cursor-sdk'], VERSIONS)).not.toBe(before);
    expect(
      harnessCapabilitiesFingerprint(HARNESSES, {
        ...VERSIONS,
        'claude-sdk': { version: '0.3.294', major: 0 },
      })
    ).not.toBe(before);
  });
});
