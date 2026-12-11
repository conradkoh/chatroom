/**
 * Terminal question port shared by interactive CLI commands.
 *
 * One readline interface per question, closed in `finally`, so an aborted or
 * failed prompt cannot leave stdin in raw mode. A non-interactive process
 * (piped input, CI) reports `false` instead of blocking on a hidden read.
 */

import { createInterface } from 'node:readline/promises';

/** A yes/no style question on the terminal. */
export interface TerminalPrompt {
  isInteractive: () => boolean;
  ask: (question: string) => Promise<string>;
}

/** Production prompt: stdin/stdout when both are a TTY. */
export function createTerminalPrompt(): TerminalPrompt {
  return {
    isInteractive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ask: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
  };
}
