import { spawnCommandProcess, type SpawnDeps } from './process/spawner.js';

export type { SpawnDeps };

export interface ProcessSpawnPort {
  spawnCommandProcess: typeof spawnCommandProcess;
}

export function createProcessSpawnPort(): ProcessSpawnPort {
  return { spawnCommandProcess };
}
