import { describe, expect, it } from 'vitest';

import { resolveLocalHandoffWake } from './resolve-local-handoff-wake.js';

const LOCAL_HANDOFF_WAKE_ENV = 'CHATROOM_LOCAL_HANDOFF_WAKE';

describe('resolveLocalHandoffWake', () => {
  it('defaults off when the variable is absent or empty', () => {
    expect(resolveLocalHandoffWake({})).toBe(false);
    expect(resolveLocalHandoffWake({ [LOCAL_HANDOFF_WAKE_ENV]: '' })).toBe(false);
    expect(resolveLocalHandoffWake({ [LOCAL_HANDOFF_WAKE_ENV]: '   ' })).toBe(false);
  });

  it.each(['1', 'true', 'TRUE', 'yes', 'on', ' 1 '])('enables for truthy value %s', (value) => {
    expect(resolveLocalHandoffWake({ [LOCAL_HANDOFF_WAKE_ENV]: value })).toBe(true);
  });

  it.each(['0', 'false', 'no', 'off', 'enabled'])('stays off for value %s', (value) => {
    expect(resolveLocalHandoffWake({ [LOCAL_HANDOFF_WAKE_ENV]: value })).toBe(false);
  });
});
