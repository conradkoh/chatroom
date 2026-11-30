import { describe, expect, it } from 'vitest';

import { assertContainerHarnessReady } from './breakout-container-preflight.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';

const CONTAINER = 'chatroom-breakout-c1';
const PROBE = { harness: 'opencode-sdk' as const, binary: 'opencode' };
const image = { exitCode: 0, stdout: 'chatroom-breakout:dev\n' };

const failsHelpers = (args: string[]) => args.some((arg) => arg.startsWith('test -x'));
const failsBinary = (args: string[]) => args.some((arg) => arg.startsWith('command -v opencode'));

describe('assertContainerHarnessReady', () => {
  it('passes a ready container with two in-container probes and no inspect', async () => {
    const docker = createFakeDockerCli();

    await expect(assertContainerHarnessReady(docker, CONTAINER, PROBE)).resolves.toBeUndefined();

    expect(docker.calls.map((call) => call.args[0])).toEqual(['exec', 'exec']);
    expect(docker.spawns).toEqual([]);
  });

  it('refuses a pre-P3 container, naming it and telling the user to recreate the room', async () => {
    const docker = createFakeDockerCli({
      respond: (args) => (failsHelpers(args) ? { exitCode: 1 } : undefined),
    });

    await expect(assertContainerHarnessReady(docker, CONTAINER, PROBE)).rejects.toMatchObject({
      code: 'BREAKOUT_CONTAINER_START_FAILED',
      message: expect.stringContaining(CONTAINER),
    });
    await expect(assertContainerHarnessReady(docker, CONTAINER, PROBE)).rejects.toMatchObject({
      message: expect.stringContaining('Retire the room and create it again'),
    });
    expect(docker.spawns).toEqual([]);
  });

  it('refuses a container whose image has no harness binary, naming the image', async () => {
    const docker = createFakeDockerCli({
      respond: (args) =>
        failsBinary(args) ? { exitCode: 1 } : args[0] === 'inspect' ? image : undefined,
    });

    await expect(assertContainerHarnessReady(docker, CONTAINER, PROBE)).rejects.toMatchObject({
      code: 'BREAKOUT_HARNESS_UNSUPPORTED',
      message: expect.stringContaining('chatroom-breakout:dev'),
    });
    expect(docker.spawns).toEqual([]);
  });

  it('falls back to the container name when the image cannot be inspected', async () => {
    const docker = createFakeDockerCli({
      respond: (args) =>
        failsBinary(args)
          ? { exitCode: 1 }
          : args[0] === 'inspect'
            ? { exitCode: 1, stderr: 'No such object' }
            : undefined,
    });

    await expect(assertContainerHarnessReady(docker, CONTAINER, PROBE)).rejects.toMatchObject({
      code: 'BREAKOUT_HARNESS_UNSUPPORTED',
      message: expect.stringContaining(`image ${CONTAINER}`),
    });
  });
});
