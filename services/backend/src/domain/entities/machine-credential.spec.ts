/**
 * Machine credential entity — unit tests.
 *
 * The revocation reason is a stored audit value, so the validator members are
 * pinned by hand. An edit to the schema alone fails the test.
 */

import { describe, expect, test } from 'vitest';

import { machineCredentialRevocationReasonValidator } from './machine-credential';

describe('machineCredentialRevocationReasonValidator', () => {
  test('members match the documented revocation reasons', () => {
    const members = machineCredentialRevocationReasonValidator.members as readonly {
      value: string;
    }[];
    expect(members.map((member) => member.value)).toEqual([
      'superseded',
      'machine-deleted',
      'host-session-revoked',
      'start-request-lost',
      'setup-timeout',
    ]);
  });
});
