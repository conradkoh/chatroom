import { describe, expect, it } from 'vitest';

import {
  breakoutHomeVolumeName,
  ensureBreakoutContainer,
  resolveBreakoutImageRef,
  resolvePublishedPort,
  toContainerConvexUrl,
  type BreakoutContainerSpec,
  type BreakoutProvisioningStep,
} from './breakout-container-runtime.js';
import { createFakeDockerCli, type MockDockerCall } from './testing/fake-docker-cli.js';

const SPEC: BreakoutContainerSpec = {
  chatroomId: 'room1',
  containerName: 'chatroom-breakout-room1',
  imageRef: 'ghcr.io/conradkoh/chatroom-breakout:1.2.3',
  hostWorkspaceDir: '/tmp/ws/room1',
  homeVolume: 'chatroom-breakout-room1-home',
  machineId: 'machine-1',
  convexUrl: 'http://127.0.0.1:3210',
  hostUid: 501,
  hostGid: 20,
};

const RUNNING_LABELS = {
  'dev.chatroom.managed': 'true',
  'dev.chatroom.breakout-chatroom-id': 'room1',
};

/** Scripted engine: `present` lists the resources that already exist; everything else fails. */
function engine(options: {
  imagePresent?: boolean;
  pullFails?: boolean;
  pullTimesOut?: boolean;
  volumePresent?: boolean;
  container?: 'absent' | 'running' | 'stopped' | 'foreign';
}) {
  const labels =
    options.container === 'foreign' ? { 'dev.chatroom.managed': 'false' } : RUNNING_LABELS;
  return (args: string[]) => {
    const [command, sub] = args;
    if (command === 'image' && sub === 'inspect')
      return { exitCode: options.imagePresent ? 0 : 1, stdout: 'sha256:x' };
    if (command === 'pull' && options.pullTimesOut)
      return { exitCode: null, stdout: 'partial progress', stderr: '', timedOut: true };
    if (command === 'pull')
      return options.pullFails ? { exitCode: 1, stderr: 'manifest unknown' } : { exitCode: 0 };
    if (command === 'volume' && sub === 'inspect')
      return { exitCode: options.volumePresent ? 0 : 1 };
    if (command === 'container' && sub === 'inspect') {
      if (options.container === undefined || options.container === 'absent') return { exitCode: 1 };
      const running = options.container === 'running' || options.container === 'foreign';
      return {
        exitCode: 0,
        stdout: JSON.stringify([{ State: { Running: running }, Config: { Labels: labels } }]),
      };
    }
    return { exitCode: 0 };
  };
}

function commands(calls: MockDockerCall[]): string[] {
  return calls.map((call) => call.args.slice(0, 2).join(' '));
}

describe('ensureBreakoutContainer', () => {
  it('on a fresh host pulls, prepares the volume, creates once with the hardened argv, and starts', async () => {
    const docker = createFakeDockerCli({ respond: engine({}) });
    const steps: BreakoutProvisioningStep[] = [];

    const result = await ensureBreakoutContainer(docker, SPEC, (step) => steps.push(step));

    expect(result).toEqual({ ok: true });
    expect(commands(docker.calls)).toEqual([
      'image inspect',
      'pull ghcr.io/conradkoh/chatroom-breakout:1.2.3',
      'container inspect',
      'volume inspect',
      'volume create',
      'run --rm',
      'create --name',
      'start chatroom-breakout-room1',
    ]);
    expect(steps).toEqual(['pulling_image', 'starting_container']);

    const create = docker.calls.find((call) => call.args[0] === 'create')!.args;
    expect(create).toEqual(expect.arrayContaining(['--init', '--restart', 'no']));
    expect(create).toEqual(expect.arrayContaining(['--label', 'dev.chatroom.managed=true']));
    expect(create).toEqual(
      expect.arrayContaining(['--label', 'dev.chatroom.breakout-chatroom-id=room1'])
    );
    expect(create).toEqual(
      expect.arrayContaining(['--label', 'dev.chatroom.machine-id=machine-1'])
    );
    expect(create).toEqual(expect.arrayContaining(['--user', '501:20']));
    expect(create).toEqual(expect.arrayContaining(['-v', '/tmp/ws/room1:/workspace']));
    expect(create).toEqual(
      expect.arrayContaining(['-v', 'chatroom-breakout-room1-home:/home/node'])
    );
    expect(create).toEqual(expect.arrayContaining(['-p', '127.0.0.1::4096']));
    expect(create).toEqual(expect.arrayContaining(['-w', '/workspace']));
    expect(create).toEqual(expect.arrayContaining(['-e', 'HOME=/home/node']));
    expect(create).toEqual(expect.arrayContaining(['-e', 'CLAUDE_CONFIG_DIR=/home/node/.claude']));
    // Always: Linux resolves the daemon gateway through this mapping; macOS has the name built in.
    expect(create).toEqual(
      expect.arrayContaining(['--add-host', 'host.docker.internal:host-gateway'])
    );
    // The keep-alive command comes after the image, so the container outlives the create.
    expect(create.slice(-3)).toEqual([SPEC.imageRef, 'sleep', 'infinity']);
  });

  it('passes the host-gateway mapping even when the Convex URL is remote', async () => {
    const docker = createFakeDockerCli({ respond: engine({}) });

    await ensureBreakoutContainer(
      docker,
      { ...SPEC, convexUrl: 'https://chatroom-cloud.duskfare.com' },
      () => undefined
    );

    const create = docker.calls.find((call) => call.args[0] === 'create')!.args;
    expect(create).toEqual(
      expect.arrayContaining(['--add-host', 'host.docker.internal:host-gateway'])
    );
  });

  it('puts no credential into the create argv or the create env', async () => {
    const docker = createFakeDockerCli({ respond: engine({}) });

    await ensureBreakoutContainer(docker, SPEC, () => undefined);

    const create = docker.calls.find((call) => call.args[0] === 'create')!.args;
    expect(create.some((arg) => /ANTHROPIC|CLAUDE_CODE_OAUTH_TOKEN/.test(arg))).toBe(false);
  });

  it('is idempotent: a running managed container is left alone', async () => {
    const docker = createFakeDockerCli({
      respond: engine({ imagePresent: true, volumePresent: true, container: 'running' }),
    });
    const steps: BreakoutProvisioningStep[] = [];

    const result = await ensureBreakoutContainer(docker, SPEC, (step) => steps.push(step));

    expect(result).toEqual({ ok: true });
    expect(commands(docker.calls)).toEqual([
      'image inspect',
      'container inspect',
      'volume inspect',
    ]);
    expect(steps).toEqual([]);
  });

  it('starts a stopped managed container without creating it again', async () => {
    const docker = createFakeDockerCli({
      respond: engine({ imagePresent: true, volumePresent: true, container: 'stopped' }),
    });

    const result = await ensureBreakoutContainer(docker, SPEC, () => undefined);

    expect(result).toEqual({ ok: true });
    expect(docker.calls.filter((call) => call.args[0] === 'start')).toHaveLength(1);
    expect(docker.calls.some((call) => call.args[0] === 'create')).toBe(false);
  });

  it('refuses a same-named container that is not managed for this room', async () => {
    const docker = createFakeDockerCli({
      respond: engine({ imagePresent: true, volumePresent: true, container: 'foreign' }),
    });

    const result = await ensureBreakoutContainer(docker, SPEC, () => undefined);

    expect(result).toMatchObject({ ok: false, code: 'BREAKOUT_CONTAINER_NAME_CONFLICT' });
    expect(docker.calls.some((call) => call.args[0] === 'create' || call.args[0] === 'start')).toBe(
      false
    );
  });

  it('reports BREAKOUT_IMAGE_UNAVAILABLE with the override hint when the pull fails', async () => {
    const docker = createFakeDockerCli({ respond: engine({ pullFails: true }) });

    const result = await ensureBreakoutContainer(docker, SPEC, () => undefined);

    expect(result).toMatchObject({ ok: false, code: 'BREAKOUT_IMAGE_UNAVAILABLE' });
    expect(result).toMatchObject({ message: expect.stringContaining('CHATROOM_BREAKOUT_IMAGE') });
  });

  it('reports a timed-out pull with a manual retry command and no partial progress', async () => {
    const docker = createFakeDockerCli({ respond: engine({ pullTimesOut: true }) });

    const result = await ensureBreakoutContainer(docker, SPEC, () => undefined);

    expect(result).toMatchObject({ ok: false, code: 'BREAKOUT_IMAGE_UNAVAILABLE' });
    expect(result).toMatchObject({
      message: expect.stringContaining('timed out'),
    });
    expect(result).toMatchObject({
      message: expect.stringContaining('docker pull ghcr.io/conradkoh/chatroom-breakout:1.2.3'),
    });
    expect(result).toMatchObject({
      message: expect.not.stringContaining('partial progress'),
    });
    expect(result).toMatchObject({
      message: expect.not.stringContaining('CHATROOM_BREAKOUT_IMAGE'),
    });
  });

  it('never removes a container or a volume', async () => {
    const docker = createFakeDockerCli({ respond: engine({}) });

    await ensureBreakoutContainer(docker, SPEC, () => undefined);

    expect(docker.calls.every((call) => call.args[0] !== 'rm')).toBe(true);
    expect(
      docker.calls.every((call) => !(call.args[0] === 'volume' && call.args[1] === 'rm'))
    ).toBe(true);
  });
});

describe('toContainerConvexUrl', () => {
  it('rewrites a loopback URL to the host gateway name', () => {
    expect(toContainerConvexUrl('http://127.0.0.1:3210')).toEqual({
      url: 'http://host.docker.internal:3210',
    });
    expect(toContainerConvexUrl('http://localhost:3210')).toEqual({
      url: 'http://host.docker.internal:3210',
    });
  });

  it('leaves a remote URL unchanged', () => {
    expect(toContainerConvexUrl('https://prod.convex.cloud')).toEqual({
      url: 'https://prod.convex.cloud',
    });
  });
});

describe('resolveBreakoutImageRef', () => {
  it('uses the published image for this CLI version by default', () => {
    expect(resolveBreakoutImageRef({}, '1.2.3')).toBe('ghcr.io/conradkoh/chatroom-breakout:1.2.3');
  });

  it('honours the CHATROOM_BREAKOUT_IMAGE override', () => {
    expect(
      resolveBreakoutImageRef({ CHATROOM_BREAKOUT_IMAGE: 'chatroom-breakout:dev' }, '1.2.3')
    ).toBe('chatroom-breakout:dev');
  });
});

describe('resolvePublishedPort', () => {
  function portEngine(answer: { exitCode?: number; stdout?: string; stderr?: string }) {
    return (args: string[]) => (args[0] === 'port' ? answer : { exitCode: 0 });
  }

  it('returns the loopback host port Docker published for the container port', async () => {
    const docker = createFakeDockerCli({ respond: portEngine({ stdout: '127.0.0.1:54321\n' }) });

    await expect(resolvePublishedPort(docker, 'chatroom-breakout-room1', 4096)).resolves.toBe(
      54321
    );
    expect(docker.calls[0]!.args).toEqual(['port', 'chatroom-breakout-room1', '4096/tcp']);
  });

  it('reads the port from the first family line when Docker prints one per address family', async () => {
    const docker = createFakeDockerCli({
      respond: portEngine({ stdout: '0.0.0.0:54321\n[::]:54321\n' }),
    });

    await expect(resolvePublishedPort(docker, 'chatroom-breakout-room1', 4096)).resolves.toBe(
      54321
    );
  });

  it('returns null when the container publishes no mapping for the port', async () => {
    const docker = createFakeDockerCli({ respond: portEngine({ stdout: '' }) });

    await expect(resolvePublishedPort(docker, 'chatroom-breakout-room1', 4096)).resolves.toBeNull();
  });

  it('returns null when the docker call fails', async () => {
    const docker = createFakeDockerCli({
      respond: portEngine({ exitCode: 1, stderr: 'No such container' }),
    });

    await expect(resolvePublishedPort(docker, 'chatroom-breakout-room1', 4096)).resolves.toBeNull();
  });

  it('returns null for output that is not a host:port mapping', async () => {
    const docker = createFakeDockerCli({ respond: portEngine({ stdout: 'not-a-mapping\n' }) });

    await expect(resolvePublishedPort(docker, 'chatroom-breakout-room1', 4096)).resolves.toBeNull();
  });
});

describe('breakoutHomeVolumeName', () => {
  it('names the home volume per room', () => {
    expect(breakoutHomeVolumeName('room1')).toBe('chatroom-breakout-room1-home');
  });
});
