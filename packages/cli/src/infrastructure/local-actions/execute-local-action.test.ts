import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executeLocalAction } from './execute-local-action.js';

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  access: vi.fn(),
}));

function mockSpawnChild(exitCode = 0) {
  const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
  const child = {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers[event] = handlers[event] ?? [];
      handlers[event].push(handler);
      if (event === 'close') {
        queueMicrotask(() => handler(exitCode));
      }
      return child;
    }),
    unref: vi.fn(),
  };
  vi.mocked(spawn).mockReturnValue(child as never);
  return { child, handlers };
}

describe('executeLocalAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(access).mockResolvedValue(undefined);
  });

  it('spawns detached shell commands with ignored stdio for open-finder', async () => {
    mockSpawnChild();

    const result = await executeLocalAction({
      action: 'open-finder',
      workingDir: '/tmp/workspace',
    });

    expect(result).toEqual({ success: true });
    expect(spawn).toHaveBeenCalledWith(
      expect.stringContaining('open'),
      [],
      expect.objectContaining({ stdio: 'ignore', detached: true, shell: true })
    );
  });

  it('checks CLI availability with detached spawn before open-vscode', async () => {
    mockSpawnChild(0);
    const secondChild = mockSpawnChild();

    const result = await executeLocalAction({
      action: 'open-vscode',
      workingDir: '/tmp/workspace',
    });

    expect(result).toEqual({ success: true });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(secondChild.child.unref).toHaveBeenCalled();
  });

  it('returns error when vscode CLI is unavailable', async () => {
    mockSpawnChild(1);

    const result = await executeLocalAction({
      action: 'open-vscode',
      workingDir: '/tmp/workspace',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('VS Code CLI');
    }
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('checks CLI availability with detached spawn before open-cursor', async () => {
    mockSpawnChild(0);
    const secondChild = mockSpawnChild();

    const result = await executeLocalAction({
      action: 'open-cursor',
      workingDir: '/tmp/workspace',
    });

    expect(result).toEqual({ success: true });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(secondChild.child.unref).toHaveBeenCalled();
  });

  it('returns error when cursor CLI is unavailable', async () => {
    mockSpawnChild(1);

    const result = await executeLocalAction({
      action: 'open-cursor',
      workingDir: '/tmp/workspace',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('Cursor CLI');
    }
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('opens the daemon logs URL with the chatroom query and no token fragment', async () => {
    mockSpawnChild();
    const previous = process.env.CHATROOM_LOCAL_WEB_PORT;
    process.env.CHATROOM_LOCAL_WEB_PORT = '12345';
    try {
      const result = await executeLocalAction({
        action: 'open-daemon-logs',
        workingDir: '/tmp/workspace',
        chatroomId: 'room-1',
      });

      expect(result).toEqual({ success: true });
      const command = vi.mocked(spawn).mock.calls[0]?.[0];
      expect(command).toContain('http://127.0.0.1:12345/?chatroomId=room-1');
      expect(command).not.toContain('#token=');
    } finally {
      if (previous === undefined) delete process.env.CHATROOM_LOCAL_WEB_PORT;
      else process.env.CHATROOM_LOCAL_WEB_PORT = previous;
    }
  });

  it('opens the AI Gateway URL on the configured port with no chatroom id or token fragment', async () => {
    mockSpawnChild();
    vi.mocked(access).mockRejectedValue(new Error('ENOENT'));
    const previous = process.env.CHATROOM_LOCAL_WEB_PORT;
    process.env.CHATROOM_LOCAL_WEB_PORT = '12345';
    try {
      const result = await executeLocalAction({
        action: 'open-ai-gateway',
        workingDir: '/nonexistent/workspace',
      });

      expect(result).toEqual({ success: true });
      expect(access).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(1);
      const [command, args, options] = vi.mocked(spawn).mock.calls[0] ?? [];
      expect(command).toContain('"http://127.0.0.1:12345/?tab=ai-gateway"');
      expect(command).not.toContain('#token=');
      expect(command).not.toContain('chatroomId');
      expect(args).toEqual([]);
      expect(options).toEqual(
        expect.objectContaining({ stdio: 'ignore', detached: true, shell: true })
      );
    } finally {
      if (previous === undefined) delete process.env.CHATROOM_LOCAL_WEB_PORT;
      else process.env.CHATROOM_LOCAL_WEB_PORT = previous;
    }
  });
});

describe('executeLocalAction reveal-in-finder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(access).mockResolvedValue(undefined);
  });

  function mockPlatform(platform: string) {
    return vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform);
  }

  it('reveals the file with open -R on darwin without a shell', async () => {
    mockSpawnChild();
    const platformSpy = mockPlatform('darwin');
    try {
      const result = await executeLocalAction({
        action: 'reveal-in-finder',
        workingDir: '/workspace',
        filePath: 'src/foo.ts',
      });
      expect(result).toEqual({ success: true });
      expect(spawn).toHaveBeenCalledWith('open', ['-R', '/workspace/src/foo.ts'], {
        stdio: 'ignore',
        detached: true,
      });
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('reveals the file with explorer /select, on win32 without a shell', async () => {
    mockSpawnChild();
    const platformSpy = mockPlatform('win32');
    try {
      const result = await executeLocalAction({
        action: 'reveal-in-finder',
        workingDir: '/workspace',
        filePath: 'src/foo.ts',
      });
      expect(result).toEqual({ success: true });
      expect(spawn).toHaveBeenCalledWith('explorer', ['/select,', '/workspace/src/foo.ts'], {
        stdio: 'ignore',
        detached: true,
      });
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('opens the containing folder with xdg-open on linux', async () => {
    mockSpawnChild();
    const platformSpy = mockPlatform('linux');
    try {
      const result = await executeLocalAction({
        action: 'reveal-in-finder',
        workingDir: '/workspace',
        filePath: 'src/foo.ts',
      });
      expect(result).toEqual({ success: true });
      expect(spawn).toHaveBeenCalledWith('xdg-open', ['/workspace/src'], {
        stdio: 'ignore',
        detached: true,
      });
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('returns an error and spawns nothing when the file does not exist', async () => {
    mockSpawnChild();
    vi.mocked(access).mockImplementation(async (target) => {
      if (target === '/workspace/src/foo.ts') throw new Error('ENOENT');
    });
    const platformSpy = mockPlatform('darwin');
    try {
      const result = await executeLocalAction({
        action: 'reveal-in-finder',
        workingDir: '/workspace',
        filePath: 'src/foo.ts',
      });
      expect(result).toEqual({
        success: false,
        error: 'File not found: /workspace/src/foo.ts',
      });
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      platformSpy.mockRestore();
    }
  });

  it('returns an error and spawns nothing for a traversal filePath', async () => {
    mockSpawnChild();
    const result = await executeLocalAction({
      action: 'reveal-in-finder',
      workingDir: '/workspace',
      filePath: '../secret.txt',
    });

    expect(result).toEqual({ success: false, error: 'Invalid file path: ../secret.txt' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('returns an error and spawns nothing for an absolute filePath', async () => {
    mockSpawnChild();
    const result = await executeLocalAction({
      action: 'reveal-in-finder',
      workingDir: '/workspace',
      filePath: '/etc/passwd',
    });

    expect(result).toEqual({ success: false, error: 'Invalid file path: /etc/passwd' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('returns an error and spawns nothing when filePath is empty', async () => {
    mockSpawnChild();
    const result = await executeLocalAction({
      action: 'reveal-in-finder',
      workingDir: '/workspace',
      filePath: '',
    });

    expect(result).toEqual({
      success: false,
      error: 'File path is required for reveal-in-finder',
    });
    expect(spawn).not.toHaveBeenCalled();
  });
});
