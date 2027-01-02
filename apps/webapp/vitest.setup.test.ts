import { describe, expect, it } from 'vitest';

describe('vitest.setup', () => {
  it.each(['localStorage', 'sessionStorage'] as const)('provides a working %s', (key) => {
    const storage = globalThis[key];

    expect(storage).toBeInstanceOf(Storage);
    expect(window[key]).toBe(storage);
    storage.setItem('probe', 'value');
    expect(storage.getItem('probe')).toBe('value');
    storage.removeItem('probe');
  });
});
