import { describe, expect, it } from 'vitest';

import {
  CHILD_ACTIONS,
  CREATE_FAILED_COPY,
  createFailureMessage,
  ELIGIBILITY_REASON_LABELS,
  EPHEMERAL_COMPLETED_LABEL,
  EPHEMERAL_COMPLETE_CONFIRM,
  EPHEMERAL_BRANCH_LABELS,
  EPHEMERAL_CHILD_FALLBACK_NAME,
  EPHEMERAL_CHILD_NAME_SEPARATOR,
  EPHEMERAL_CHILD_FEEDBACK,
  EPHEMERAL_CLEANUP_COPY,
  EPHEMERAL_CLEANUP_RECOVERY,
  EPHEMERAL_CLEANUP_RETRY_LABEL,
  EPHEMERAL_CREATE_CHOICES,
  EPHEMERAL_CREATE_FIELD_COPY,
  EPHEMERAL_CREDENTIAL_WARNING_LABELS,
  EPHEMERAL_ERROR_LABELS,
  EPHEMERAL_GROUP_LABEL,
  EPHEMERAL_LISTING,
  EPHEMERAL_STATE_LABELS,
  EPHEMERAL_STEP_LABELS,
  formatPreviousBranchLabel,
  lookupCleanupFailure,
  lookupDeleteFailure,
  NEW_EPHEMERAL_CHATROOM_DIALOG,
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

  it('pins the one displayed-name delimiter', () => {
    expect(EPHEMERAL_CHILD_NAME_SEPARATOR).toBe(' · ');
    expect(EPHEMERAL_CHILD_FALLBACK_NAME).toBe('Ephemeral chatroom');
  });

  it('pins the detached-head branch label', () => {
    expect(EPHEMERAL_BRANCH_LABELS).toEqual({ detachedHead: 'detached HEAD' });
  });

  it('formats the one previous-branch clause', () => {
    expect(formatPreviousBranchLabel('main', 'feat/invoices')).toBe(
      'main (previously: feat/invoices)'
    );
  });

  it('covers the three non-not-main eligibility reasons', () => {
    expect(ELIGIBILITY_REASON_LABELS).toEqual({
      'workspace-missing': 'This chatroom has no workspace to copy.',
      'host-offline': 'The workspace host is offline.',
      'host-unbound': 'The workspace host does not report its machine id.',
    });
  });

  it('covers the six failure categories', () => {
    expect(Object.keys(EPHEMERAL_ERROR_LABELS)).toHaveLength(6);
    expect(EPHEMERAL_ERROR_LABELS).toEqual({
      'no-host': 'No host connected',
      'host-lost': 'Host lost',
      'setup-timeout': 'Setup timed out',
      'workspace-missing': 'Workspace not found',
      'workspace-copy-failed': 'Workspace copy failed',
      'workspace-register-failed': 'Workspace registration failed',
    });
  });

  it('labels every host credential warning', () => {
    expect(EPHEMERAL_CREDENTIAL_WARNING_LABELS).toEqual({
      'git-missing': 'Git is not installed on the host',
      'gh-missing': 'GitHub CLI is not installed on the host',
      'gh-unauthenticated': 'GitHub CLI is not signed in on the host',
      'gh-check-failed': 'Host GitHub sign-in could not be used',
    });
  });

  it('keeps the three host-only step labels in order', () => {
    expect(Object.keys(EPHEMERAL_STEP_LABELS)).toEqual([
      'claim-host',
      'copy-workspace',
      'register-workspace',
    ]);
    expect(EPHEMERAL_STEP_LABELS['claim-host']).toBe('Claim a host');
    expect(EPHEMERAL_STEP_LABELS['copy-workspace']).toBe('Copy the workspace');
    expect(EPHEMERAL_STEP_LABELS['register-workspace']).toBe('Register the workspace');
  });

  it('maps the five non-ready phases to their words and the completed state separately', () => {
    expect(EPHEMERAL_STATE_LABELS).toEqual({
      preparing: 'Preparing',
      starting: 'Starting',
      failed: 'Failed',
      deleting: 'Deleting',
      'delete-failed': 'Delete failed',
    });
    expect(EPHEMERAL_COMPLETED_LABEL).toBe('Completed');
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

  it('pins the copied-workspace cleanup copy and maps the two host codes', () => {
    expect(EPHEMERAL_CLEANUP_COPY.pending).toBe('Removing the copied workspace…');
    expect(EPHEMERAL_CLEANUP_RECOVERY).toEqual({
      heading: 'Workspace cleanup failed',
      groupLabel: 'Failed workspace cleanup',
    });
    expect(EPHEMERAL_CLEANUP_RETRY_LABEL).toBe('Retry workspace cleanup');
    expect(lookupCleanupFailure('host-offline')).toBe(
      'The copied workspace was not removed. The host is offline.'
    );
    expect(lookupCleanupFailure('host-lost')).toBe(
      'The copied workspace was not removed. The host stopped responding.'
    );
    expect(lookupCleanupFailure('something-new')).toBe('The copied workspace was not removed.');
    expect(lookupCleanupFailure(undefined)).toBe('The copied workspace was not removed.');
  });

  it('pins the child completion confirmation with four facts', () => {
    expect(EPHEMERAL_COMPLETE_CONFIRM.title).toBe('Mark this ephemeral chatroom as complete?');
    expect(EPHEMERAL_COMPLETE_CONFIRM.facts).toEqual([
      'Running agents and command runs stop. In-flight work is lost.',
      'Its copied workspace is removed.',
      'The chatroom leaves the list. Its history stays readable at its direct link.',
      'It is not moved to the Completed tab.',
    ]);
    expect(EPHEMERAL_COMPLETE_CONFIRM.cancelled).toBe('Cancel');
    expect(EPHEMERAL_COMPLETE_CONFIRM.confirm).toBe('Mark as Complete');
    expect(EPHEMERAL_COMPLETE_CONFIRM.busy).toBe('Marking as complete...');
    expect(EPHEMERAL_COMPLETE_CONFIRM.failed).toBe(
      'Could not mark this chatroom as complete. Try again.'
    );
  });

  it('pins the inline reports', () => {
    expect(EPHEMERAL_CHILD_FEEDBACK).toEqual({
      readStatusFailed: 'Could not update the read status. Try again.',
      cleanupRetryFailed: 'Could not retry the workspace cleanup. Try again.',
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
      emptyHint: 'Tap New Ephemeral Chatroom to start one.',
      error: 'Could not load ephemeral chatrooms.',
      errorHint: 'Check your connection and try again.',
      retry: 'Try again',
    });
    expect(EPHEMERAL_LISTING.title).toBe(EPHEMERAL_GROUP_LABEL);
  });

  it('pins the dialog footnote and keeps the title on the shared label', () => {
    expect(NEW_EPHEMERAL_CHATROOM_DIALOG.emptyNote).toBe(
      'Create Chatroom opens the new chatroom at once. An empty message creates it without a first message.'
    );
    expect(NEW_EPHEMERAL_CHATROOM_DIALOG.title).toBe(NEW_EPHEMERAL_CHATROOM_LABEL);
  });

  it('pins the create choice copy string by string', () => {
    expect(EPHEMERAL_CREATE_CHOICES).toEqual({
      teamLabel: 'Team',
      presetLabel: 'Model preset',
      inherit: 'Inherit from parent',
      none: 'No preset',
      parentTeamPrefix: 'Parent: ',
      parentPresetPrefix: 'Parent: ',
      parentNoPreset: 'Parent has no preset',
      loadingPresets: 'Loading presets...',
      loadingChoices: 'Loading chatroom options',
      noPresets: 'No saved presets for this team.',
      noPresetMatch: 'No presets match.',
      presetsUnavailable: 'Presets are unavailable for this chatroom.',
      searchPlaceholder: 'Search presets...',
    });
  });

  it('pins the field failure copy string by string', () => {
    expect(EPHEMERAL_CREATE_FIELD_COPY).toEqual({
      agentModelPresetId:
        'That model preset is not available. Choose another preset and try again.',
      teamPresetId: 'That team is not available. Choose another team and try again.',
    });
  });

  it('maps a rejected create to the field copy or the fallback', () => {
    expect(createFailureMessage('offline')).toBe(CREATE_FAILED_COPY);
    expect(createFailureMessage(null)).toBe(CREATE_FAILED_COPY);
    expect(createFailureMessage(new Error('offline'))).toBe(CREATE_FAILED_COPY);
    expect(
      createFailureMessage({ data: { code: 'VALIDATION_ERROR', fields: ['agentModelPresetId'] } })
    ).toBe(EPHEMERAL_CREATE_FIELD_COPY.agentModelPresetId);
    expect(
      createFailureMessage({ data: { code: 'VALIDATION_ERROR', fields: ['teamPresetId'] } })
    ).toBe(EPHEMERAL_CREATE_FIELD_COPY.teamPresetId);
    expect(createFailureMessage({ data: { code: 'VALIDATION_ERROR', fields: [] } })).toBe(
      CREATE_FAILED_COPY
    );
    expect(createFailureMessage({ data: { code: 'VALIDATION_ERROR' } })).toBe(CREATE_FAILED_COPY);
    expect(createFailureMessage({ data: { code: 'CONFLICT', fields: ['teamPresetId'] } })).toBe(
      CREATE_FAILED_COPY
    );
  });
});
