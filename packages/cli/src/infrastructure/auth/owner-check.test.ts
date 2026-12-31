import { describe, expect, it } from 'vitest';

import {
  checkSessionOwner,
  formatBackendCredentialOwnerLines,
  formatOwnerMismatchLines,
  type SessionValidation,
} from './owner-check.js';
import type { Id } from '../../api.js';

describe('checkSessionOwner', () => {
  it('accepts a valid session for the expected owner', () => {
    expect(
      checkSessionOwner({ valid: true, userId: 'user-1' as Id<'users'>, userName: 'Ada' }, 'user-1')
    ).toEqual({ ok: true, userId: 'user-1' as Id<'users'>, userName: 'Ada' });
  });

  it('accepts a valid session without a user name', () => {
    expect(
      checkSessionOwner(
        { valid: true, userId: 'user-1' as Id<'users'> } as SessionValidation,
        'user-1'
      )
    ).toEqual({
      ok: true,
      userId: 'user-1' as Id<'users'>,
      userName: undefined,
    });
  });

  it('reports a mismatch with expected and actual owners', () => {
    expect(
      checkSessionOwner({ valid: true, userId: 'user-2' as Id<'users'>, userName: 'Bob' }, 'user-1')
    ).toEqual({
      ok: false,
      kind: 'owner-mismatch',
      expectedUserId: 'user-1',
      actualUserId: 'user-2',
      actualUserName: 'Bob',
    });
  });

  it('reports a mismatch without a user name', () => {
    expect(
      checkSessionOwner(
        { valid: true, userId: 'user-2' as Id<'users'> } as SessionValidation,
        'user-1'
      )
    ).toEqual({
      ok: false,
      kind: 'owner-mismatch',
      expectedUserId: 'user-1',
      actualUserId: 'user-2',
      actualUserName: undefined,
    });
  });

  it('accepts a valid session when no expected owner is supplied', () => {
    expect(
      checkSessionOwner(
        { valid: true, userId: 'user-9' as Id<'users'>, userName: 'Ada' },
        undefined
      )
    ).toEqual({ ok: true, userId: 'user-9' as Id<'users'>, userName: 'Ada' });
  });

  it('reports an invalid session when no expected owner is supplied', () => {
    expect(checkSessionOwner({ valid: false, reason: 'Session expired' }, undefined)).toEqual({
      ok: false,
      kind: 'invalid-session',
      reason: 'Session expired',
    });
  });

  it('reports an invalid session with its reason', () => {
    expect(checkSessionOwner({ valid: false, reason: 'Session expired' }, 'user-1')).toEqual({
      ok: false,
      kind: 'invalid-session',
      reason: 'Session expired',
    });
  });
});

describe('formatOwnerMismatchLines', () => {
  it('names the actual owner with its user name when present', () => {
    expect(
      formatOwnerMismatchLines({
        expectedUserId: 'user-1',
        actualUserId: 'user-2',
        actualUserName: 'Bob',
      })
    ).toEqual([
      '❌ Credential owner mismatch',
      '   Backend credential owner: user-2 (Bob)',
      '   Expected owner: user-1',
    ]);
  });

  it('names only the actual owner ID when no user name is present', () => {
    expect(formatOwnerMismatchLines({ expectedUserId: 'user-1', actualUserId: 'user-2' })).toEqual([
      '❌ Credential owner mismatch',
      '   Backend credential owner: user-2',
      '   Expected owner: user-1',
    ]);
  });

  it('names only the actual owner ID when the user name is empty', () => {
    expect(
      formatOwnerMismatchLines({
        expectedUserId: 'user-1',
        actualUserId: 'user-2',
        actualUserName: '',
      })
    ).toEqual([
      '❌ Credential owner mismatch',
      '   Backend credential owner: user-2',
      '   Expected owner: user-1',
    ]);
  });

  it('strips terminal escape sequences from every printed value', () => {
    expect(
      formatOwnerMismatchLines({
        expectedUserId: 'user-1\u001B[31m',
        actualUserId: 'user-2\u0007',
        actualUserName: '\u001B]8;;https://evil.example\u0007Bob\u001B]8;;\u0007',
      })
    ).toEqual([
      '❌ Credential owner mismatch',
      '   Backend credential owner: user-2 (Bob)',
      '   Expected owner: user-1',
    ]);
  });
});

describe('formatBackendCredentialOwnerLines', () => {
  it('names the backend owner with its user name when present', () => {
    expect(formatBackendCredentialOwnerLines({ userId: 'user-9', userName: 'Ada' })).toEqual([
      '⚠️  No --owner-user-id supplied to daemon start. Using the stored credential.',
      '   Backend credential owner: user-9 (Ada)',
      '   Pass --owner-user-id user-9 to enforce this owner on daemon start.',
    ]);
  });

  it('strips terminal escape sequences from every printed value', () => {
    const lines = formatBackendCredentialOwnerLines({
      userId: 'user-9\u001B[31m',
      userName: '\u001B]8;;https://evil.example\u0007Ada\u0007',
    });
    expect(lines[1]).toBe('   Backend credential owner: user-9 (Ada)');
    expect(lines[2]).toBe('   Pass --owner-user-id user-9 to enforce this owner on daemon start.');
  });
});
