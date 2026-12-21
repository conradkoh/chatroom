import { describe, expect, it } from 'vitest';

import { createProcessSpawnPort } from './process-spawn.js';
import { spawnCommandProcess } from './process/spawner.js';

describe('createProcessSpawnPort', () => {
  it('exposes spawnCommandProcess from the process host', () => {
    const port = createProcessSpawnPort();
    expect(port.spawnCommandProcess).toBe(spawnCommandProcess);
  });
});
