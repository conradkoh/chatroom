// fallow-ignore-file unused-file
/**
 * Test double for the DockerCli port. Records every call and answers from a scripted table, so the
 * detection, runtime, launcher and handler tests never touch a real engine.
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import type { DockerCli, DockerRunResult } from '../docker-cli.js';

export interface MockDockerCall {
  args: string[];
  env: NodeJS.ProcessEnv | undefined;
}

export interface FakeDockerCli extends DockerCli {
  calls: MockDockerCall[];
  spawns: MockDockerCall[];
  /** Every interactive child, in spawn order, so a test can emit on its stdout/stderr. */
  children: ChildProcessWithoutNullStreams[];
}

export type DockerResponder = (
  args: string[],
  call: MockDockerCall
) => Partial<DockerRunResult> | undefined;

export function createFakeDockerCli(options?: {
  binaryPath?: string | null;
  respond?: DockerResponder;
}): FakeDockerCli {
  const calls: MockDockerCall[] = [];
  const spawns: MockDockerCall[] = [];
  const children: ChildProcessWithoutNullStreams[] = [];
  return {
    calls,
    spawns,
    children,
    async binaryPath() {
      return options?.binaryPath === undefined ? '/usr/local/bin/docker' : options.binaryPath;
    },
    // fallow-ignore-next-line complexity
    async run(args, opts) {
      const call = { args: [...args], env: opts.env };
      calls.push(call);
      const answer = options?.respond?.(call.args, call) ?? {};
      return {
        exitCode: answer.exitCode === undefined ? 0 : answer.exitCode,
        stdout: answer.stdout ?? '',
        stderr: answer.stderr ?? '',
        timedOut: answer.timedOut ?? false,
        notFound: answer.notFound ?? false,
      };
    },
    spawnInteractive(args, opts) {
      spawns.push({ args: [...args], env: opts.env });
      const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams;
      Object.assign(child, {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        pid: 4242,
        killed: false,
        exitCode: null,
        kill: () => true,
      });
      children.push(child);
      return child;
    },
  };
}
