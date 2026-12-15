import { describe, expect, it } from 'vitest';

import {
  CHILD_ACTIONS,
  CREATE_FAILED_COPY,
  ELIGIBILITY_REASON_LABELS,
  EPHEMERAL_ARCHIVED_LABEL,
  EPHEMERAL_ARCHIVE_CONFIRM,
  EPHEMERAL_CHILD_FALLBACK_NAME,
  EPHEMERAL_CHILD_FEEDBACK,
  EPHEMERAL_CLEANUP_COPY,
  EPHEMERAL_CLEANUP_RECOVERY,
  EPHEMERAL_CLEANUP_RETRY_LABEL,
  EPHEMERAL_CREDENTIAL_WARNING_LABELS,
  EPHEMERAL_ERROR_LABELS,
  EPHEMERAL_GROUP_LABEL,
  EPHEMERAL_LISTING,
  EPHEMERAL_STATE_LABELS,
  EPHEMERAL_STEP_LABELS,
  lookupCleanupFailure,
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

  it('labels every host credential warning', () => {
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

  it('maps the five non-ready phases to their words and the archived state separately', () => {
    expect(EPHEMERAL_STATE_LABELS).toEqual({
      preparing: 'Preparing',
      starting: 'Starting',
      failed: 'Failed',
      deleting: 'Deleting',
      'delete-failed': 'Delete failed',
    });
    expect(EPHEMERAL_ARCHIVED_LABEL).toBe('Archived');
    expect(EPHEMERAL_STATE_LABELS).not.toHaveProperty('ready');
  });

  it('maps the two host delete failures and falls back safely', () => {
    expect(lookupDeleteFailure('host-offline')).toBe(
      'Host is not connected. Start it, then retry.'
    );
    expect(lookupDeleteFailure('host-lost')).toBe('Host stopped responding. Try again.');
    expect(lookupDeleteFailure('something-new')).toBe('Delete failed. Try again.');
    expect(lookupDeleteFailure(undefined)).toBe('Delete failed. Try again.');
  });

  it('keeps only the two recovery actions and drops the delete copy', () => {
    expect(CHILD_ACTIONS).toEqual({
      retrySetup: 'Retry setup',
      retryDelete: 'Retry delete',
    });
    expect(CHILD_ACTIONS).not.toHaveProperty('delete');
    expect(CREATE_FAILED_COPY).toBe('Could not create the ephemeral chatroom. Try again.');
  });

  it('pins the cleanup copy and maps the two host codes', () => {
    expect(EPHEMERAL_CLEANUP_COPY.pending).toBe('Removing the ephemeral machine…');
    expect(EPHEMERAL_CLEANUP_RECOVERY).toEqual({
      heading: 'Machine cleanup failed',
      groupLabel: 'Failed machine cleanup',
    });
    expect(EPHEMERAL_CLEANUP_RETRY_LABEL).toBe('Retry machine cleanup');
    expect(lookupCleanupFailure('host-offline')).toBe(
      'The machine was not removed. The host is offline.'
    );
    expect(lookupCleanupFailure('host-lost')).toBe(
      'The machine was not removed. The host stopped responding.'
    );
    expect(lookupCleanupFailure('something-new')).toBe('The machine was not removed.');
    expect(lookupCleanupFailure(undefined)).toBe('The machine was not removed.');
  });

  it('pins the child archive confirmation with four facts', () => {
    expect(EPHEMERAL_ARCHIVE_CONFIRM.title).toBe('Archive this ephemeral chatroom?');
    expect(EPHEMERAL_ARCHIVE_CONFIRM.facts).toEqual([
      'Running agents and command runs stop. In-flight work is lost.',
      'Its ephemeral machine and copied workspace are removed.',
      'The chatroom leaves the list. Its history stays readable at its direct link.',
      'It is not moved to the Completed tab.',
    ]);
    expect(EPHEMERAL_ARCHIVE_CONFIRM.cancelled).toBe('Cancel');
    expect(EPHEMERAL_ARCHIVE_CONFIRM.confirm).toBe('Archive');
    expect(EPHEMERAL_ARCHIVE_CONFIRM.busy).toBe('Archiving...');
    expect(EPHEMERAL_ARCHIVE_CONFIRM.failed).toBe('Could not archive this chatroom. Try again.');
  });

  it('pins the inline reports', () => {
    expect(EPHEMERAL_CHILD_FEEDBACK).toEqual({
      readStatusFailed: 'Could not update the read status. Try again.',
      cleanupRetryFailed: 'Could not retry the machine cleanup. Try again.',
      setupRetryFailed: 'Could not retry the setup. Try again.',
      deleteRetryFailed: 'Could not retry the delete. Try again.',
    });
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
