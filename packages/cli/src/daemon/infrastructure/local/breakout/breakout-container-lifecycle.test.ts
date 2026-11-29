import { describe, expect, it, vi } from 'vitest';

import {
  listManagedBreakoutContainers,
  reconcileBreakoutContainers,
  stopBreakoutContainer,
} from './breakout-container-runtime.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';

const PS_OUTPUT = 'chatroom-breakout-a\ta\trunning\nchatroom-breakout-b\tb\texited\n';

describe('listManagedBreakoutContainers', () => {
  it('reads each managed container and whether it is running from labels', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ stdout: PS_OUTPUT }) });

    const containers = await listManagedBreakoutContainers(docker);

    expect(containers).toEqual([
      { chatroomId: 'a', containerName: 'chatroom-breakout-a', running: true },
      { chatroomId: 'b', containerName: 'chatroom-breakout-b', running: false },
    ]);
    expect(docker.calls[0]?.args).toContain('label=dev.chatroom.managed=true');
  });

  it('treats a failed listing as no containers', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ exitCode: 1, stderr: 'engine down' }) });

    await expect(listManagedBreakoutContainers(docker)).resolves.toEqual([]);
  });
});

describe('stopBreakoutContainer', () => {
  it('kills exec children, then stops the container, and never removes it', async () => {
    const docker = createFakeDockerCli();

    await stopBreakoutContainer(docker, 'chatroom-breakout-room1');

    expect(docker.calls.map((call) => call.args)).toEqual([
      ['exec', 'chatroom-breakout-room1', '/usr/local/bin/chatroom-exec-kill', '--all'],
      ['stop', '-t', '10', 'chatroom-breakout-room1'],
    ]);
    expect(docker.calls.every((call) => call.args[0] !== 'rm')).toBe(true);
  });

  it('throws when the stop does not succeed, so the caller reports it', async () => {
    const docker = createFakeDockerCli({
      respond: (args) => (args[0] === 'stop' ? { exitCode: 1, stderr: 'boom' } : undefined),
    });

    await expect(stopBreakoutContainer(docker, 'chatroom-breakout-room1')).rejects.toThrow('boom');
  });
});

describe('reconcileBreakoutContainers', () => {
  const log = vi.fn();

  function fleet(
    listRoomStates: (
      ids: string[]
    ) => Promise<{ chatroomId: string; lifecycle: string; generation: number }[]>
  ) {
    const docker = createFakeDockerCli({
      respond: (args) => {
        if (args[0] === 'ps')
          return {
            stdout:
              'chatroom-breakout-live\tlive\trunning\n' +
              'chatroom-breakout-retired\tretired\trunning\n' +
              'chatroom-breakout-gone\tgone\trunning\n',
          };
        return undefined;
      },
    });
    return { docker, listRoomStates: vi.fn(listRoomStates) };
  }

  it('stops containers of retired or unknown rooms and leaves the live room running', async () => {
    const { docker, listRoomStates } = fleet(async () => [
      { chatroomId: 'live', lifecycle: 'running', generation: 1 },
      { chatroomId: 'retired', lifecycle: 'retired', generation: 1 },
    ]);

    await reconcileBreakoutContainers({ docker, listRoomStates, log }, { clearStrayExecs: false });

    expect(listRoomStates).toHaveBeenCalledTimes(1);
    expect(listRoomStates).toHaveBeenCalledWith(['live', 'retired', 'gone']);
    const stopped = docker.calls
      .filter((call) => call.args[0] === 'stop')
      .map((call) => call.args[3]);
    expect(stopped).toEqual(['chatroom-breakout-retired', 'chatroom-breakout-gone']);
    expect(docker.calls.some((call) => call.args[0] === 'rm')).toBe(false);
  });

  it('clears stray execs of live running containers only when asked at startup', async () => {
    const { docker, listRoomStates } = fleet(async () => [
      { chatroomId: 'live', lifecycle: 'running', generation: 1 },
      { chatroomId: 'retired', lifecycle: 'retired', generation: 1 },
      { chatroomId: 'gone', lifecycle: 'running', generation: 1 },
    ]);

    await reconcileBreakoutContainers({ docker, listRoomStates, log }, { clearStrayExecs: true });

    const execs = docker.calls
      .filter((call) => call.args[0] === 'exec')
      .map((call) => call.args[1]);
    expect(execs).toContain('chatroom-breakout-live');
  });

  it('never kills a live turn during a refresh reconcile', async () => {
    const { docker, listRoomStates } = fleet(async () => [
      { chatroomId: 'live', lifecycle: 'running', generation: 1 },
      { chatroomId: 'retired', lifecycle: 'retired', generation: 1 },
      { chatroomId: 'gone', lifecycle: 'running', generation: 1 },
    ]);

    await reconcileBreakoutContainers({ docker, listRoomStates, log }, { clearStrayExecs: false });

    const execTargets = docker.calls
      .filter((call) => call.args[0] === 'exec')
      .map((call) => call.args[1]);
    expect(execTargets).not.toContain('chatroom-breakout-live');
  });

  it('returns before any backend call when no managed container exists', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ stdout: '' }) });
    const listRoomStates = vi.fn(async () => []);

    await reconcileBreakoutContainers({ docker, listRoomStates, log }, { clearStrayExecs: true });

    expect(listRoomStates).not.toHaveBeenCalled();
  });

  it('never throws when the backend lookup fails', async () => {
    const { docker } = fleet(async () => {
      throw new Error('convex unreachable');
    });
    const listRoomStates = vi.fn(async () => {
      throw new Error('convex unreachable');
    });

    await expect(
      reconcileBreakoutContainers({ docker, listRoomStates, log }, { clearStrayExecs: true })
    ).resolves.toBeUndefined();
  });
});
