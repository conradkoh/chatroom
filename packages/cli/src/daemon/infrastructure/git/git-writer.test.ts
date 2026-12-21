import { beforeEach, describe, expect, it, vi } from 'vitest';

import { discardFile, GIT_WRITE_TIMEOUT_MS, gitPull, gitPush } from './git-writer.js';

const mockRunGit = vi.fn();

vi.mock('./run-command.js', () => ({
  runGit: (...args: unknown[]) => mockRunGit(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('discardFile', () => {
  it('passes filePath as argv element via runGit', async () => {
    mockRunGit.mockResolvedValue({ stdout: '', stderr: '' });
    const filePath = 'src/evil;rm -rf /';

    await discardFile('/repo', filePath);

    expect(mockRunGit).toHaveBeenCalledWith(['checkout', '--', filePath], '/repo');
  });
});

describe('gitPull', () => {
  it('forwards the git write timeout to runGit', async () => {
    mockRunGit.mockResolvedValue({ stdout: '', stderr: '' });

    await gitPull('/repo');

    expect(mockRunGit).toHaveBeenCalledWith(['pull'], '/repo', {
      timeout: GIT_WRITE_TIMEOUT_MS,
    });
  });
});

describe('gitPush', () => {
  it('forwards the git write timeout to runGit', async () => {
    mockRunGit.mockResolvedValue({ stdout: '', stderr: '' });

    await gitPush('/repo');

    expect(mockRunGit).toHaveBeenCalledWith(['push'], '/repo', {
      timeout: GIT_WRITE_TIMEOUT_MS,
    });
  });
});

describe('GIT_WRITE_TIMEOUT_MS', () => {
  it('is 60 seconds', () => {
    expect(GIT_WRITE_TIMEOUT_MS).toBe(60_000);
  });
});
