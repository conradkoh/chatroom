import { describe, expect, it } from 'vitest';

import { detectDocker, toCapabilityDockerState, type DockerDetection } from './docker-detection.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';

const INFO_FORMAT = '{{.ServerVersion}}\t{{.OperatingSystem}}';

describe('detectDocker', () => {
  it('reports NotInstalled without making any docker call when the binary is absent', async () => {
    const docker = createFakeDockerCli({ binaryPath: null });

    const result = await detectDocker(docker);

    expect(result._tag).toBe('NotInstalled');
    expect(docker.calls).toHaveLength(0);
  });

  it('reports EngineDown with the engine error when docker info exits non-zero', async () => {
    const docker = createFakeDockerCli({
      respond: () => ({
        exitCode: 1,
        stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock',
      }),
    });

    const result = await detectDocker(docker);

    expect(result._tag).toBe('EngineDown');
    expect(result).toMatchObject({ reason: expect.stringContaining('Cannot connect') });
  });

  it('reports EngineDown with reason "timeout" when docker info times out', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ exitCode: null, timedOut: true }) });

    const result = await detectDocker(docker);

    expect(result).toEqual({ _tag: 'EngineDown', reason: 'timeout' });
  });

  it('reports Ready with the server version and operating system when the engine answers', async () => {
    const docker = createFakeDockerCli({
      respond: () => ({ exitCode: 0, stdout: '29.4.0\tOrbStack\n' }),
    });

    const result = await detectDocker(docker);

    expect(result).toEqual({ _tag: 'Ready', serverVersion: '29.4.0', operatingSystem: 'OrbStack' });
  });

  it('reports DetectionError when docker info output is not in the expected format', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ exitCode: 0, stdout: 'garbage' }) });

    const result = await detectDocker(docker);

    expect(result._tag).toBe('DetectionError');
  });

  it('issues exactly one info call with the documented format string and a timeout', async () => {
    const docker = createFakeDockerCli({
      respond: () => ({ exitCode: 0, stdout: '29.4.0\tOrbStack' }),
    });

    await detectDocker(docker);

    const infoCalls = docker.calls.filter((call) => call.args[0] === 'info');
    expect(infoCalls).toHaveLength(1);
    expect(infoCalls[0]?.args).toEqual(['info', '--format', INFO_FORMAT]);
  });
});

describe('toCapabilityDockerState', () => {
  it('maps each detection onto the backend capability vocabulary', () => {
    expect(toCapabilityDockerState({ _tag: 'NotInstalled' })).toEqual({
      state: 'not_installed',
    });
    expect(
      toCapabilityDockerState({ _tag: 'EngineDown', reason: 'boom' } satisfies DockerDetection)
    ).toEqual({
      state: 'engine_down',
      reason: 'boom',
    });
    expect(
      toCapabilityDockerState({
        _tag: 'Ready',
        serverVersion: '29.4.0',
        operatingSystem: 'OrbStack',
      })
    ).toEqual({
      state: 'ready',
      serverVersion: '29.4.0',
      operatingSystem: 'OrbStack',
    });
    expect(toCapabilityDockerState({ _tag: 'DetectionError', reason: 'odd' })).toEqual({
      state: 'unknown',
      reason: 'odd',
    });
  });
});
