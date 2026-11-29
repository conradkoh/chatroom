import { describe, expect, it } from 'vitest';

import { harnessCapabilitiesFingerprint } from './capabilities-snapshot.js';

const HARNESSES = ['claude-sdk', 'opencode-sdk'];
const VERSIONS = { 'claude-sdk': { version: '0.3.293', major: 0 } };

describe('harnessCapabilitiesFingerprint', () => {
  it('is stable for the same inputs and the same breakout report', () => {
    const report = { docker: { state: 'engine_down', reason: 'timeout' } };

    expect(harnessCapabilitiesFingerprint(HARNESSES, VERSIONS, report)).toBe(
      harnessCapabilitiesFingerprint(HARNESSES, VERSIONS, {
        docker: { state: 'engine_down', reason: 'timeout' },
      })
    );
  });

  it('changes when the Docker state changes, so the refresh pushes it', () => {
    const before = harnessCapabilitiesFingerprint(HARNESSES, VERSIONS, {
      docker: { state: 'engine_down', reason: 'timeout' },
    });
    const after = harnessCapabilitiesFingerprint(HARNESSES, VERSIONS, {
      docker: { state: 'ready', serverVersion: '29.4.0', operatingSystem: 'OrbStack' },
    });

    expect(after).not.toBe(before);
  });

  it('keeps the legacy two-argument string when no breakout report is supplied', () => {
    expect(harnessCapabilitiesFingerprint(HARNESSES, VERSIONS)).toBe(
      harnessCapabilitiesFingerprint(HARNESSES, VERSIONS, undefined)
    );
    expect(
      harnessCapabilitiesFingerprint(HARNESSES, VERSIONS, { docker: { state: 'ready' } })
    ).not.toBe(harnessCapabilitiesFingerprint(HARNESSES, VERSIONS));
  });
});
