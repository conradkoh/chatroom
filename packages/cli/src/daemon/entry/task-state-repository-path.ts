import { homedir } from 'node:os';
import { join } from 'node:path';

/** Resolves the daemon-local SQLite database for durable task state. */
export function resolveTaskStateRepositoryPath(machineId: string): string {
  return join(homedir(), '.chatroom', 'daemon', machineId, 'task-state.sqlite');
}
