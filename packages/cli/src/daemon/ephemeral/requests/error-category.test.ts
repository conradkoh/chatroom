import type { EphemeralStartError } from '@workspace/backend/src/domain/entities/ephemeral-start.js';
import { describe, expect, it } from 'vitest';

import { categoryFor, type HostStartCause } from './error-category.js';

const CAUSES: HostStartCause[] = [
  'workspace-missing',
  'workspace-copy-failed',
  'workspace-register-failed',
];
const TIME_CAUSES: EphemeralStartError[] = ['no-host', 'host-lost', 'setup-timeout'];

describe('categoryFor', () => {
  it.each(CAUSES)('maps %s with no failed step', (cause: HostStartCause) => {
    expect(categoryFor(cause)).toEqual({ errorCategory: cause });
    expect(categoryFor(cause)).not.toHaveProperty('failedStep');
  });

  it('maps only the three workspace categories and never a time cause', () => {
    for (const cause of CAUSES) {
      expect(TIME_CAUSES).not.toContain(categoryFor(cause).errorCategory);
    }
  });
});
