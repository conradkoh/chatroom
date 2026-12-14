import { describe, expect, it } from 'vitest';

import {
  CHILD_ACTIONS,
  CREATE_FAILED_COPY,
  DELETE_CONFIRM,
  ELIGIBILITY_REASON_LABELS,
  EPHEMERAL_CHILD_FALLBACK_NAME,
  EPHEMERAL_CREDENTIAL_WARNING_LABELS,
  EPHEMERAL_ERROR_LABELS,
  EPHEMERAL_GROUP_LABEL,
  EPHEMERAL_LISTING,
  EPHEMERAL_STATE_LABELS,
  EPHEMERAL_STEP_LABELS,
  lookupDeleteFailure,
  NEW_EPHEMERAL_CHATROOM_LABEL,
} from './ephemeralCopy';

describe('ephemeralCopy', () => {
  it('labels the palette command and the nested group', () => {
    expect(NEW_EPHEMERAL_CHATROOM_LABEL).toBe('New Ephemeral Chatroom');
    expect(EPHEMERAL_GROUP_LABEL).toBe('Ephemeral chatrooms');
  });

  it('names a child that has no name yet', () => {
    expect(EPHEMERAL_CHILD_FALLBACK_NAME).toBe('Ephemeral chatroom');
  });

  it('covers the five non-not-main eligibility reasons', () => {
    expect(ELIGIBILITY_REASON_LABELS).toEqual({
      'workspace-missing': 'This chatroom has no workspace to copy.',
      'host-offline': 'The workspace host is offline.',
      'host-unbound': 'The workspace host does not report its machine id.',
      'docker-unknown': 'Checking Docker on the workspace host.',
      'docker-unavailable': 'Docker is not available on the workspace host.',
    });
  });

  it('covers the eleven failure categories including the two workspace ones', () => {
    expect(Object.keys(EPHEMERAL_ERROR_LABELS)).toHaveLength(11);
    expect(EPHEMERAL_ERROR_LABELS['workspace-missing']).toBe('Workspace not found');
    expect(EPHEMERAL_ERROR_LABELS['workspace-copy-failed']).toBe('Workspace copy failed');
    expect(EPHEMERAL_ERROR_LABELS['docker-unavailable']).toBe('Docker unavailable');
    expect(EPHEMERAL_ERROR_LABELS['registration-failed']).toBe('Daemon registration failed');
  });

  it('covers the four host credential warning codes', () => {
    expect(EPHEMERAL_CREDENTIAL_WARNING_LABELS).toEqual({
      'git-missing': 'Git is not installed on the host',
      'gh-missing': 'GitHub CLI is not installed on the host',
      'gh-unauthenticated': 'GitHub CLI is not signed in on the host',
      'gh-check-failed': 'Host GitHub sign-in could not be used',
    });
  });

  it('keeps the six step labels in create-core order', () => {
    expect(Object.keys(EPHEMERAL_STEP_LABELS)).toEqual([
      'claim-host',
      'prepare-image',
      'deliver-credentials',
      'create-machine',
      'open-channel',
      'register-daemon',
    ]);
    expect(EPHEMERAL_STEP_LABELS['claim-host']).toBe('Claim a host');
    expect(EPHEMERAL_STEP_LABELS['register-daemon']).toBe('Register the daemon');
  });

  it('maps the six phases to six words', () => {
    expect(EPHEMERAL_STATE_LABELS).toEqual({
      preparing: 'Preparing',
      starting: 'Starting',
      ready: 'Ready',
      failed: 'Failed',
      deleting: 'Deleting',
      'delete-failed': 'Delete failed',
    });
  });

  it('maps the two host delete failures and falls back safely', () => {
    expect(lookupDeleteFailure('host-offline')).toBe(
      'Host is not connected. Start it, then retry.'
    );
    expect(lookupDeleteFailure('host-lost')).toBe('Host stopped responding. Try again.');
    expect(lookupDeleteFailure('something-new')).toBe('Delete failed. Try again.');
    expect(lookupDeleteFailure(undefined)).toBe('Delete failed. Try again.');
  });

  it('pins the action and confirmation copy', () => {
    expect(CHILD_ACTIONS).toEqual({
      retrySetup: 'Retry setup',
      retryDelete: 'Retry delete',
      delete: 'Delete ephemeral chatroom',
    });
    expect(DELETE_CONFIRM).toEqual({
      title: 'Delete ephemeral chatroom?',
      body: 'Its machine and copied workspace are removed from the host. This cannot be undone.',
      cancel: 'Cancel',
      confirm: 'Delete chatroom',
    });
    expect(CREATE_FAILED_COPY).toBe('Could not create the ephemeral chatroom. Try again.');
  });

  it('pins the mobile listing copy', () => {
    expect(EPHEMERAL_LISTING).toEqual({
      entry: 'View Ephemeral Chatrooms',
      title: 'Ephemeral chatrooms',
      close: 'Close',
      loading: 'Loading ephemeral chatrooms',
      empty: 'No ephemeral chatrooms yet.',
      emptyHint: 'Run New Ephemeral Chatroom from the Command Palette.',
      error: 'Could not load ephemeral chatrooms.',
      errorHint: 'Check your connection and try again.',
      retry: 'Try again',
    });
    // The sheet title and the sidebar group label name the same thing.
    expect(EPHEMERAL_LISTING.title).toBe(EPHEMERAL_GROUP_LABEL);
  });
});
