import { execFile } from 'node:child_process';

export type CommandResult = { exitCode: number | null; stdout: string; stderr: string };

export interface CommandRunner {
  run(
    executable: string,
    args: readonly string[],
    options: { timeoutMs: number; env: NodeJS.ProcessEnv }
  ): Promise<CommandResult>;
}

const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

/** Runs one executable and always resolves with its exit code and output. */
export function createCommandRunner(): CommandRunner {
  return {
    run(executable, args, options) {
      return new Promise((resolve) => {
        execFile(
          executable,
          [...args],
          {
            timeout: options.timeoutMs,
            env: options.env,
            shell: process.platform === 'win32',
            windowsHide: true,
            maxBuffer: MAX_BUFFER_BYTES,
          },
          (error, stdout, stderr) => {
            if (error === null) {
              resolve({ exitCode: 0, stdout, stderr });
              return;
            }
            // A spawn failure puts a string code (for example ENOENT) on the error, while the
            // Node type declares a number. Keep only a numeric exit code.
            const code: unknown = error.code;
            resolve({
              exitCode: typeof code === 'number' ? code : null,
              stdout,
              stderr,
            });
          }
        );
      });
    },
  };
}
