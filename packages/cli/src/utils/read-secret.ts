/**
 * Read a secret without echo.
 *
 * Non-interactive stdin (pipe, CI) is read to EOF and trimmed. On a TTY the
 * line is read in raw mode so nothing is echoed; Enter submits and Ctrl-C
 * aborts. The value is trimmed but not validated here.
 */

import { readStdin } from './stdin.js';

export interface ReadSecretDeps {
  stdin: Pick<
    NodeJS.ReadStream,
    'isTTY' | 'setRawMode' | 'resume' | 'pause' | 'setEncoding' | 'on' | 'off'
  >;
  stderr: Pick<NodeJS.WriteStream, 'write'>;
  readAllStdin: () => Promise<string>;
}

export function createDefaultReadSecretDeps(): ReadSecretDeps {
  return { stdin: process.stdin, stderr: process.stderr, readAllStdin: readStdin };
}

function readHiddenLine(deps: ReadSecretDeps, prompt: string): Promise<string> {
  const { stdin, stderr } = deps;
  stderr.write(prompt);
  stdin.setEncoding('utf8');
  stdin.setRawMode(true);
  stdin.resume();

  return new Promise<string>((resolve, reject) => {
    let value = '';
    // fallow-ignore-next-line complexity
    const onData = (chunk: string): void => {
      const settle = (): void => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off('data', onData);
        stderr.write('\n');
      };
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          settle();
          resolve(value);
          return;
        }
        if (char === '\u0003') {
          settle();
          reject(new Error('Cancelled'));
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };
    stdin.on('data', onData);
  });
}

export async function readSecret(
  deps: ReadSecretDeps = createDefaultReadSecretDeps(),
  prompt = 'Claude credential (input hidden): '
): Promise<string> {
  if (!deps.stdin.isTTY) return (await deps.readAllStdin()).trim();
  return (await readHiddenLine(deps, prompt)).trim();
}
