import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FLEET_IMAGE_REPOSITORY, fleetImageRef } from './image.js';

describe('fleetImageRef', () => {
  it('pins the GHCR repository and the CLI version', () => {
    expect(fleetImageRef('1.2.3')).toBe('ghcr.io/conradkoh/chatroom-ephemeral:1.2.3');
  });

  it('matches the image name that the publish workflow pushes', () => {
    const workflow = readFileSync(
      join(import.meta.dirname, '../../../../../.github/workflows/publish-fleet-image.yml'),
      'utf8'
    );
    expect(FLEET_IMAGE_REPOSITORY).toBe('ghcr.io/conradkoh/chatroom-ephemeral');
    expect(workflow).toContain(`IMAGE_NAME: ${FLEET_IMAGE_REPOSITORY}`);
  });
});
