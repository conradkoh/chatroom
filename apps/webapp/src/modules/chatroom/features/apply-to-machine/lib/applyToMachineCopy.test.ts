import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it } from 'vitest';

import {
  APPLY_TO_MACHINE_COPY,
  applyToMachineProgressValue,
  describeApplyToMachineActionError,
  describeApplyToMachineProgress,
  describeApplyToMachineRunCounts,
  describeApplyToMachineStartError,
  describeApplyToMachineTargetRow,
  describeApplyToMachineTerminal,
  describeStopConfirmBody,
  mapApplyToMachineUnavailable,
  sameTeamConsequence,
  switchConsequence,
} from './applyToMachineCopy';
import type {
  ApplyToMachineRun,
  ApplyToMachineTargetJob,
  ApplyToMachineTargetOutcome,
  ApplyToMachineUnavailableCode,
} from '../types/applyToMachine';

const roomId = (id: string) => id as Id<'chatroom_rooms'>;

const ZERO_COUNTS: ApplyToMachineRun['counts'] = {
  total: 0,
  pending: 0,
  changed: 0,
  unchanged: 0,
  skipped: 0,
  failed: 0,
};

function run(overrides: Partial<ApplyToMachineRun> = {}): ApplyToMachineRun {
  return {
    runId: 'run-1' as never,
    status: 'running',
    source: {
      teamStructureId: 'duo@1',
      teamName: 'Duo',
      workspaceLabel: 'host-a:/repo',
      hasSavedSettings: true,
    },
    counts: { ...ZERO_COUNTS },
    canCancel: true,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function job(overrides: Partial<ApplyToMachineTargetJob> = {}): ApplyToMachineTargetJob {
  return {
    chatroomId: roomId('room-alpha'),
    displayName: 'Alpha',
    status: 'done',
    outcome: 'team_switched',
    ...overrides,
  };
}

describe('APPLY_TO_MACHINE_COPY', () => {
  it('holds every exact string', () => {
    expect(APPLY_TO_MACHINE_COPY).toEqual({
      triggerLabel: 'Apply to machine',
      pickerTitle: 'Apply to machine',
      optionLabel: 'Apply to machine',
      optionDescription:
        "Copy this chatroom's team, harness and model settings to the other active chatrooms on this machine.",
      noSavedSettingsNote:
        'This chatroom has no saved agent settings, so only the team will be copied.',
      dialogTitle: 'Apply to other chatrooms on this machine?',
      dialogTeamLabel: 'Team',
      dialogWorkspaceLabel: 'Workspace',
      dialogRunNote:
        'Every other active chatroom on this machine is updated one at a time in the background. You can cancel it while it runs.',
      confirmLabel: 'Apply to chatrooms on this machine',
      starting: 'Starting…',
      cancel: 'Cancel',
      inProgress: 'An apply to machine is already running on this machine.',
      startErrorFallback: 'Could not start the apply. Try again.',
      actionErrorFallback: 'Could not update the apply. Try again.',
      unavailableNoTeam: 'Select a team in this chatroom first.',
      unavailableNoWorkspace:
        'This chatroom has no active workspace. Open a workspace on the machine first.',
      unavailableMachineNotOwned: "This workspace's machine is not registered to you.",
      runHeader: 'Apply to machine',
      progressDiscovering: 'Finding chatrooms on this machine…',
      progressAriaLabel: 'Apply progress',
      cancelRun: 'Cancel apply',
      stopConfirmTitle: 'Stop applying?',
      stopKeep: 'Keep applying',
      stopConfirm: 'Stop apply',
      cancellingRun: 'Cancelling…',
      summaryHeader: 'Applied to chatrooms on this machine',
      cancelledRun: 'Apply cancelled',
      staleRunHeader: 'Apply stopped',
      failedRunHeader: 'Apply failed',
      staleSourceRun: 'The current chatroom changed before all chatrooms were updated.',
      failedRun: 'Could not finish applying to all chatrooms.',
      summaryDismiss: 'Dismiss apply summary',
      noChatroomsChanged: 'No chatrooms changed',
      noTargets: 'No other active chatrooms use this machine.',
      loadMore: 'Load more',
      targetsLoadingLabel: 'Loading chatrooms',
      notAppliedLabel: 'NOT APPLIED',
    });
  });
});

describe('mapApplyToMachineUnavailable', () => {
  it('maps each unavailable code to the fixed copy', () => {
    const cases: [ApplyToMachineUnavailableCode, string][] = [
      ['no_team', 'Select a team in this chatroom first.'],
      [
        'no_workspace',
        'This chatroom has no active workspace. Open a workspace on the machine first.',
      ],
      ['machine_not_owned', "This workspace's machine is not registered to you."],
    ];
    for (const [code, copy] of cases) {
      expect(mapApplyToMachineUnavailable({ code, message: 'backend text' })).toBe(copy);
    }
  });

  it('falls back to the backend message for an unknown code', () => {
    expect(
      mapApplyToMachineUnavailable({
        code: 'something_new' as ApplyToMachineUnavailableCode,
        message: 'Backend reason',
      })
    ).toBe('Backend reason');
  });
});

describe('start and action error helpers', () => {
  it('uses the start fallback for an unknown thrown value', () => {
    expect(describeApplyToMachineStartError(new Error('transport'))).toBe(
      'Could not start the apply. Try again.'
    );
  });

  it('uses the backend payload message for a coded start error', () => {
    const appError = Object.assign(new Error('x'), {
      data: { code: 'ACCESS_DENIED', message: 'You do not have access to this chatroom' },
    });
    expect(describeApplyToMachineStartError(appError)).toBe(
      'You do not have access to this chatroom'
    );
  });

  it('uses the action fallback for an unknown thrown value', () => {
    expect(describeApplyToMachineActionError(new Error('transport'))).toBe(
      'Could not update the apply. Try again.'
    );
  });

  it('uses the backend payload message for a coded action error', () => {
    const appError = Object.assign(new Error('x'), {
      data: { code: 'ACCESS_DENIED', message: 'You do not have access to this chatroom' },
    });
    expect(describeApplyToMachineActionError(appError)).toBe(
      'You do not have access to this chatroom'
    );
  });
});

describe('describeApplyToMachineProgress', () => {
  it('names the discovering phase with no found count at zero', () => {
    expect(describeApplyToMachineProgress(run({ status: 'discovering' }))).toBe(
      'Finding chatrooms on this machine…'
    );
  });

  it('appends the found count while discovering', () => {
    expect(
      describeApplyToMachineProgress(
        run({ status: 'discovering', counts: { ...ZERO_COUNTS, total: 50, pending: 50 } })
      )
    ).toBe('Finding chatrooms on this machine… 50 found');
  });

  it('reports done over total while running', () => {
    expect(
      describeApplyToMachineProgress(
        run({ status: 'running', counts: { ...ZERO_COUNTS, total: 12, pending: 9, changed: 3 } })
      )
    ).toBe('Applying to chatrooms… 3 of 12 done');
  });
});

describe('applyToMachineProgressValue', () => {
  it('keeps the bar empty while discovering with max at least one', () => {
    expect(applyToMachineProgressValue(run({ status: 'discovering' }))).toEqual({
      value: 0,
      max: 1,
    });
    expect(
      applyToMachineProgressValue(
        run({ status: 'discovering', counts: { ...ZERO_COUNTS, total: 12, pending: 12 } })
      )
    ).toEqual({ value: 0, max: 12 });
  });

  it('uses done and total while running', () => {
    expect(
      applyToMachineProgressValue(
        run({ status: 'running', counts: { ...ZERO_COUNTS, total: 12, pending: 9, changed: 3 } })
      )
    ).toEqual({ value: 3, max: 12 });
  });
});

describe('describeApplyToMachineRunCounts', () => {
  it('joins the complete counts in fixed order', () => {
    expect(
      describeApplyToMachineRunCounts(
        run({
          status: 'complete',
          counts: { total: 3, pending: 0, changed: 2, unchanged: 1, skipped: 0, failed: 0 },
        })
      )
    ).toBe('2 chatrooms changed · 1 already matched');
  });

  it('appends the not-applied count on a partial cancelled run', () => {
    expect(
      describeApplyToMachineRunCounts(
        run({
          status: 'cancelled',
          counts: { total: 3, pending: 2, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      )
    ).toBe('1 chatroom changed · 2 not applied');
  });

  it('reports already matched when every target is unchanged', () => {
    expect(
      describeApplyToMachineRunCounts(
        run({
          status: 'complete',
          counts: { total: 1, pending: 0, changed: 0, unchanged: 1, skipped: 0, failed: 0 },
        })
      )
    ).toBe('1 already matched');
  });

  it('reports the empty state for a complete run with no targets', () => {
    expect(describeApplyToMachineRunCounts(run({ status: 'complete' }))).toBe(
      'No other active chatrooms use this machine.'
    );
  });

  it('reports No chatrooms changed for another terminal status with no targets', () => {
    expect(describeApplyToMachineRunCounts(run({ status: 'cancelled' }))).toBe(
      'No chatrooms changed'
    );
  });

  it('joins failed and not-applied parts on a complete run with failures', () => {
    expect(
      describeApplyToMachineRunCounts(
        run({
          status: 'complete',
          counts: { total: 2, pending: 0, changed: 1, unchanged: 0, skipped: 0, failed: 1 },
        })
      )
    ).toBe('1 chatroom changed · 1 failed');
  });
});

describe('describeApplyToMachineTerminal', () => {
  it('returns null while discovering or running', () => {
    expect(describeApplyToMachineTerminal(run({ status: 'discovering' }))).toBeNull();
    expect(describeApplyToMachineTerminal(run({ status: 'running' }))).toBeNull();
  });

  it('maps a complete run with no failures to a success status', () => {
    expect(
      describeApplyToMachineTerminal(
        run({
          status: 'complete',
          counts: { total: 2, pending: 0, changed: 1, unchanged: 1, skipped: 0, failed: 0 },
        })
      )
    ).toEqual({
      role: 'status',
      tone: 'success',
      header: 'Applied to chatrooms on this machine',
      message: null,
      countsLine: '1 chatroom changed · 1 already matched',
    });
  });

  it('maps a complete run with failures to an error alert', () => {
    expect(
      describeApplyToMachineTerminal(
        run({
          status: 'complete',
          counts: { total: 2, pending: 0, changed: 1, unchanged: 0, skipped: 0, failed: 1 },
        })
      )
    ).toMatchObject({
      role: 'alert',
      tone: 'error',
      header: 'Applied to chatrooms on this machine',
    });
  });

  it('maps a cancelled run to a neutral status', () => {
    expect(
      describeApplyToMachineTerminal(
        run({
          status: 'cancelled',
          counts: { total: 3, pending: 2, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      )
    ).toEqual({
      role: 'status',
      tone: 'neutral',
      header: 'Apply cancelled',
      message: null,
      countsLine: '1 chatroom changed · 2 not applied',
    });
  });

  it('maps a stale-source run to an error alert with the stale message', () => {
    expect(
      describeApplyToMachineTerminal(
        run({
          status: 'stale_source',
          counts: { total: 3, pending: 2, changed: 1, unchanged: 0, skipped: 0, failed: 0 },
        })
      )
    ).toEqual({
      role: 'alert',
      tone: 'error',
      header: 'Apply stopped',
      message: 'The current chatroom changed before all chatrooms were updated.',
      countsLine: '1 chatroom changed · 2 not applied',
    });
  });

  it('maps a failed run to an error alert with the failure message', () => {
    expect(describeApplyToMachineTerminal(run({ status: 'failed' }))).toEqual({
      role: 'alert',
      tone: 'error',
      header: 'Apply failed',
      message: 'Could not finish applying to all chatrooms.',
      countsLine: 'No chatrooms changed',
    });
  });
});

describe('describeStopConfirmBody', () => {
  it('states that changed chatrooms stay changed and pending ones will not change', () => {
    expect(
      describeStopConfirmBody(
        run({
          counts: { total: 12, pending: 9, changed: 3, unchanged: 0, skipped: 0, failed: 0 },
        })
      )
    ).toBe('Chatrooms that already changed stay changed. 9 chatrooms will not be changed.');
  });

  it('states that nothing has changed yet with one pending chatroom', () => {
    expect(
      describeStopConfirmBody(
        run({ counts: { total: 1, pending: 1, changed: 0, unchanged: 0, skipped: 0, failed: 0 } })
      )
    ).toBe('No chatroom has changed yet. 1 chatroom will not be changed.');
  });

  it('omits the pending sentence when nothing is pending', () => {
    expect(
      describeStopConfirmBody(
        run({ counts: { total: 1, pending: 0, changed: 1, unchanged: 0, skipped: 0, failed: 0 } })
      )
    ).toBe('Chatrooms that already changed stay changed.');
  });
});

describe('describeApplyToMachineTargetRow', () => {
  it('labels a pending job NOT APPLIED with muted text and no reason', () => {
    expect(
      describeApplyToMachineTargetRow(
        job({ status: 'pending', outcome: undefined, reason: 'ignored', failedRoles: [] })
      )
    ).toEqual({
      chatroomId: 'room-alpha',
      displayName: 'Alpha',
      label: 'NOT APPLIED',
      labelClassName: 'text-chatroom-text-muted',
      failedRoles: [],
    });
  });

  it('labels every outcome with its theme token class', () => {
    const outcomes: [ApplyToMachineTargetOutcome, string, string][] = [
      ['team_switched', 'TEAM SWITCHED', 'text-chatroom-status-info'],
      ['updated', 'UPDATED', 'text-chatroom-status-success'],
      ['restarted', 'RESTARTED', 'text-chatroom-status-info'],
      ['saved', 'SAVED', 'text-chatroom-status-success'],
      ['failed', 'FAILED', 'text-chatroom-status-error'],
      ['skipped', 'SKIPPED', 'text-chatroom-text-muted'],
      ['unchanged', 'UNCHANGED', 'text-chatroom-text-muted'],
    ];
    for (const [outcome, label, cls] of outcomes) {
      const row = describeApplyToMachineTargetRow(job({ outcome }));
      expect(row.label).toBe(label);
      expect(row.labelClassName).toBe(cls);
    }
  });

  it('keeps the reason verbatim and uses the error class only for a failed outcome', () => {
    const failed = describeApplyToMachineTargetRow(
      job({
        outcome: 'failed',
        reason: 'Role could not be saved',
        failedRoles: [{ role: 'builder', reason: 'This role runs a custom agent' }],
      })
    );
    expect(failed.reason).toBe('Role could not be saved');
    expect(failed.reasonClassName).toBe('text-chatroom-status-error');
    expect(failed.failedRoles).toEqual([
      { role: 'builder', reason: 'This role runs a custom agent' },
    ]);

    const skipped = describeApplyToMachineTargetRow(
      job({ outcome: 'skipped', reason: 'Changed before it could be updated — skipped.' })
    );
    expect(skipped.reason).toBe('Changed before it could be updated — skipped.');
    expect(skipped.reasonClassName).toBe('text-chatroom-status-warning');
  });
});

describe('consequence sentences', () => {
  it('names the source team in the switch consequence', () => {
    expect(switchConsequence('Duo')).toBe(
      'Chatrooms on a different team are switched to Duo. Every running agent in those chatrooms stops and nothing restarts automatically.'
    );
  });

  it('names the source team in the same-team consequence', () => {
    expect(sameTeamConsequence('Duo')).toBe(
      'In chatrooms already on Duo, a running agent whose harness or model changes restarts. Agents that are not running are saved only.'
    );
  });

  it('keeps the no-saved-settings note text', () => {
    expect(APPLY_TO_MACHINE_COPY.noSavedSettingsNote).toBe(
      'This chatroom has no saved agent settings, so only the team will be copied.'
    );
  });
});
