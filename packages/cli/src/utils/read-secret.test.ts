import { describe, expect, it, vi } from 'vitest';

import { readSecret, type ReadSecretDeps } from './read-secret.js';

/** Non-TTY deps: the secret comes from the piped stdin reader. */
function pipedDeps(input: string): ReadSecretDeps {
  return {
    stdin: {
      isTTY: false,
      setRawMode: vi.fn(),
      resume: vi.fn(),
      pause: vi.fn(),
      setEncoding: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    } as unknown as ReadSecretDeps['stdin'],
    stderr: { write: vi.fn() },
    readAllStdin: vi.fn().mockResolvedValue(input),
  };
}

describe('readSecret', () => {
  it('trims piped stdin', async () => {
    await expect(readSecret(pipedDeps('  sk-ant-oat-x\n'))).resolves.toBe('sk-ant-oat-x');
  });

  it('returns an empty string for empty piped stdin', async () => {
    await expect(readSecret(pipedDeps(''))).resolves.toBe('');
  });
});
