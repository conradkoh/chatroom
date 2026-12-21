import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import { describe, expect, it } from 'vitest';

import {
  APPLY_TO_MACHINE_COPY,
  applyToMachinePrimaryLabel,
  describeApplyToMachineError,
  describeApplyToMachinePicker,
  describeApplyToMachinePlanCounts,
  describeApplyToMachineSummary,
  mapApplyToMachineUnavailable,
  planTargetRows,
  sameTeamConsequence,
  switchConsequence,
} from './applyToMachineCopy';
import type {
  ApplyToMachinePlan,
  ApplyToMachinePlanCounts,
  ApplyToMachineResult,
  ApplyToMachineTargetOutcome,
  ApplyToMachineUnavailableCode,
} from '../types/applyToMachine';

const roomId = (id: string) => id as Id<'chatroom_rooms'>;

const ZERO_COUNTS: ApplyToMachinePlanCounts = {
  teamSwitched: 0,
  agentSettingsUpdated: 0,
  alreadyMatching: 0,
  skipped: 0,
  runningAgentsToStop: 0,
  runningAgentsToRestart: 0,
};

function plan(overrides: Partial<ApplyToMachinePlan> = {}): ApplyToMachinePlan {
  return {
    source: {
      teamStructureId: 'duo@1',
      teamName: 'Duo',
      workspaceLabel: 'host-a:/repo',
      hasSavedSettings: true,
    },
    targets: [],
    counts: { ...ZERO_COUNTS },
    token: 'token-1',
    unavailable: null,
    ...overrides,
  };
}

function complete(
  targets: {
    id: string;
    outcome: ApplyToMachineTargetOutcome;
    reason?: string;
    failedRoles?: { role: string; reason: string }[];
  }[]
): Extract<ApplyToMachineResult, { outcome: 'complete' }> {
  return {
    outcome: 'complete',
    targets: targets.map((target) => ({
      chatroomId: roomId(target.id),
      displayName: target.id.toUpperCase(),
      outcome: target.outcome,
      ...(target.reason === undefined ? {} : { reason: target.reason }),
      ...(target.failedRoles === undefined ? {} : { failedRoles: target.failedRoles }),
    })),
  };
}

describe('APPLY_TO_MACHINE_COPY', () => {
  it('holds every PRD-fixed string exactly', () => {
    expect(APPLY_TO_MACHINE_COPY).toEqual({
      triggerLabel: 'Apply to machine',
      pickerTitle: 'Apply to machine',
      optionLabel: 'Apply to machine',
      optionDescription:
        "Copy this chatroom's team, harness and model settings to the other active chatrooms on this machine.",
      checking: 'Checking chatrooms…',
      allMatching: 'Every other active chatroom on this machine already matches this chatroom.',
      noTargets: 'No other active chatrooms use this machine.',
      noSavedSettingsNote:
        'This chatroom has no saved agent settings, so only the team will be copied.',
      unavailableNoTeam: 'Select a team in this chatroom first.',
      unavailableNoWorkspace:
        'This chatroom has no active workspace. Open a workspace on the machine first.',
      unavailableMachineNotOwned: "This workspace's machine is not registered to you.",
      planErrorFallback: 'Could not check the other chatrooms. Try again.',
      applyErrorFallback: 'Could not apply to the other chatrooms. Try again.',
      dialogTitle: 'Apply to other chatrooms on this machine?',
      dialogTeamLabel: 'Team',
      dialogWorkspaceLabel: 'Workspace',
      dialogLoading: 'Checking chatrooms…',
      staleSource: 'The current chatroom changed while you were reviewing. Nothing was applied.',
      staleTargetReason: 'Changed while you were reviewing — skipped.',
      reviewAgain: 'Review again',
      cancel: 'Cancel',
      applying: 'Applying…',
      summaryHeader: 'Applied to chatrooms on this machine',
      summaryDismiss: 'Dismiss apply summary',
      noChatroomsChanged: 'No chatrooms changed',
    });
  });
});

describe('mapApplyToMachineUnavailable', () => {
  it('returns null for a healthy plan with no query error', () => {
    expect(mapApplyToMachineUnavailable(null, null)).toBeNull();
  });

  it('maps each unavailable code to the fixed PRD copy', () => {
    const cases: [ApplyToMachineUnavailableCode, string][] = [
      ['no_team', 'Select a team in this chatroom first.'],
      [
        'no_workspace',
        'This chatroom has no active workspace. Open a workspace on the machine first.',
      ],
      ['machine_not_owned', "This workspace's machine is not registered to you."],
    ];
    for (const [code, copy] of cases) {
      expect(mapApplyToMachineUnavailable({ code, message: 'backend text' }, null)).toBe(copy);
    }
  });

  it('falls back to the backend message for an unknown code', () => {
    expect(
      mapApplyToMachineUnavailable(
        { code: 'something_new' as ApplyToMachineUnavailableCode, message: 'Backend reason' },
        null
      )
    ).toBe('Backend reason');
  });

  it('maps a query error through describeError with the plan fallback', () => {
    expect(mapApplyToMachineUnavailable(null, new Error('transport'))).toBe(
      'Could not check the other chatrooms. Try again.'
    );
    const appError = Object.assign(new Error('x'), {
      data: { code: 'ACCESS_DENIED', message: 'You do not have access to this chatroom' },
    });
    expect(mapApplyToMachineUnavailable(null, appError)).toBe(
      'You do not have access to this chatroom'
    );
  });
});

describe('describeApplyToMachineError', () => {
  it('uses the apply fallback for an unknown thrown value', () => {
    expect(describeApplyToMachineError(new Error('transport'))).toBe(
      'Could not apply to the other chatrooms. Try again.'
    );
  });

  it('uses the backend payload message for a coded error', () => {
    const appError = Object.assign(new Error('x'), {
      data: {
        code: 'AGENT_OPERATION_LIMIT',
        message: 'Agent operation exceeded the target limit.',
      },
    });
    expect(describeApplyToMachineError(appError)).toBe(
      'Agent operation exceeded the target limit.'
    );
  });
});

describe('applyToMachinePrimaryLabel', () => {
  it('uses the singular form only for one chatroom', () => {
    expect(applyToMachinePrimaryLabel(1)).toBe('Apply to 1 chatroom');
    expect(applyToMachinePrimaryLabel(2)).toBe('Apply to 2 chatrooms');
    expect(applyToMachinePrimaryLabel(12)).toBe('Apply to 12 chatrooms');
  });
});

describe('describeApplyToMachinePlanCounts', () => {
  it('omits every zero part and returns no agent line when no agent changes', () => {
    expect(describeApplyToMachinePlanCounts(ZERO_COUNTS)).toEqual({
      changeCount: 0,
      changeCountsLine: '',
      agentCountsLine: null,
    });
  });

  it('joins the non-zero parts in the fixed order with the agent counts', () => {
    expect(
      describeApplyToMachinePlanCounts({
        teamSwitched: 1,
        agentSettingsUpdated: 2,
        alreadyMatching: 1,
        skipped: 1,
        runningAgentsToStop: 2,
        runningAgentsToRestart: 1,
      })
    ).toEqual({
      changeCount: 3,
      changeCountsLine:
        '1 team switched · 2 agent settings updated · 1 already matching · 1 skipped',
      agentCountsLine: '2 running agents will stop · 1 running agent will restart',
    });
  });

  it('uses the singular forms for one running agent stop and restart', () => {
    expect(
      describeApplyToMachinePlanCounts({
        ...ZERO_COUNTS,
        teamSwitched: 1,
        runningAgentsToStop: 1,
        runningAgentsToRestart: 1,
      }).agentCountsLine
    ).toBe('1 running agent will stop · 1 running agent will restart');
  });

  it('keeps only the agent parts that are non-zero', () => {
    expect(
      describeApplyToMachinePlanCounts({ ...ZERO_COUNTS, runningAgentsToRestart: 3 })
        .agentCountsLine
    ).toBe('3 running agents will restart');
  });
});

describe('describeApplyToMachinePicker', () => {
  const targets = [
    { chatroomId: roomId('room-alpha'), displayName: 'Alpha', kind: 'team_switch' as const },
  ];

  it('disables the option and shows Checking while the plan loads', () => {
    expect(describeApplyToMachinePicker(undefined, true)).toEqual({
      optionEnabled: false,
      statusLine: 'Checking chatrooms…',
      showNoSavedSettingsNote: false,
      changeCount: 0,
    });
  });

  it('disables the option on an unavailable plan', () => {
    expect(
      describeApplyToMachinePicker(
        plan({
          unavailable: { code: 'no_team', message: 'Select a team in this chatroom first.' },
        }),
        false
      )
    ).toEqual({
      optionEnabled: false,
      statusLine: 'Checking chatrooms…',
      showNoSavedSettingsNote: false,
      changeCount: 0,
    });
  });

  it('shows the no-target copy when there are no other active chatrooms', () => {
    expect(describeApplyToMachinePicker(plan(), false)).toEqual({
      optionEnabled: false,
      statusLine: 'No other active chatrooms use this machine.',
      showNoSavedSettingsNote: false,
      changeCount: 0,
    });
  });

  it('shows the all-matching copy when every target already matches', () => {
    expect(
      describeApplyToMachinePicker(
        plan({ targets, counts: { ...ZERO_COUNTS, alreadyMatching: 1 } }),
        false
      )
    ).toEqual({
      optionEnabled: false,
      statusLine: 'Every other active chatroom on this machine already matches this chatroom.',
      showNoSavedSettingsNote: false,
      changeCount: 0,
    });
  });

  it('enables the option when a team switch or update changes a chatroom', () => {
    expect(
      describeApplyToMachinePicker(
        plan({ targets, counts: { ...ZERO_COUNTS, teamSwitched: 1 } }),
        false
      )
    ).toEqual({
      optionEnabled: true,
      statusLine: null,
      showNoSavedSettingsNote: false,
      changeCount: 1,
    });
  });

  it('adds the no-saved-settings note only for a team switch without saved settings', () => {
    const noSaved = plan({
      targets,
      source: {
        teamStructureId: 'duo@1',
        teamName: 'Duo',
        workspaceLabel: 'host-a:/repo',
        hasSavedSettings: false,
      },
      counts: { ...ZERO_COUNTS, teamSwitched: 1 },
    });
    expect(describeApplyToMachinePicker(noSaved, false).showNoSavedSettingsNote).toBe(true);

    // Same teams: only an update changes. The team copy is not partial, so no note.
    expect(
      describeApplyToMachinePicker(
        { ...noSaved, counts: { ...ZERO_COUNTS, agentSettingsUpdated: 1 } },
        false
      ).showNoSavedSettingsNote
    ).toBe(false);

    // Saved settings exist: nothing is partial.
    expect(
      describeApplyToMachinePicker(
        { ...noSaved, source: { ...noSaved.source, hasSavedSettings: true } },
        false
      ).showNoSavedSettingsNote
    ).toBe(false);
  });
});

describe('planTargetRows', () => {
  it('maps every target kind to its label, class, and optional skipped reason', () => {
    const rows = planTargetRows(
      plan({
        targets: [
          { chatroomId: roomId('room-a'), displayName: 'Alpha', kind: 'team_switch' },
          { chatroomId: roomId('room-b'), displayName: 'Beta', kind: 'update' },
          { chatroomId: roomId('room-c'), displayName: 'Gamma', kind: 'unchanged' },
          {
            chatroomId: roomId('room-d'),
            displayName: 'Delta',
            kind: 'skipped',
            reason: 'A team switch is still stopping the previous agents',
          },
        ],
      })
    );

    expect(rows).toEqual([
      {
        chatroomId: 'room-a',
        displayName: 'Alpha',
        label: 'switches team',
        labelClassName: 'text-chatroom-status-info',
      },
      {
        chatroomId: 'room-b',
        displayName: 'Beta',
        label: 'updates agent settings',
        labelClassName: 'text-chatroom-status-info',
      },
      {
        chatroomId: 'room-c',
        displayName: 'Gamma',
        label: 'already matches',
        labelClassName: 'text-chatroom-text-muted',
      },
      {
        chatroomId: 'room-d',
        displayName: 'Delta',
        label: 'skipped',
        labelClassName: 'text-chatroom-text-muted',
        reason: 'A team switch is still stopping the previous agents',
        reasonClassName: 'text-chatroom-status-warning',
      },
    ]);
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
});

describe('describeApplyToMachineSummary', () => {
  it('joins the non-zero changed, matched, and skipped counts', () => {
    const view = describeApplyToMachineSummary(
      complete([
        { id: 'alpha', outcome: 'team_switched' },
        { id: 'beta', outcome: 'restarted' },
        { id: 'gamma', outcome: 'unchanged' },
        { id: 'delta', outcome: 'skipped', reason: 'Changed while you were reviewing — skipped.' },
      ])
    );

    expect(view.countsLine).toBe('2 chatrooms changed · 1 already matched · 1 skipped');
    expect(view.hasFailure).toBe(false);
  });

  it('uses the singular changed form for one chatroom', () => {
    expect(
      describeApplyToMachineSummary(complete([{ id: 'alpha', outcome: 'updated' }])).countsLine
    ).toBe('1 chatroom changed');
  });

  it('reports No chatrooms changed when the only outcome is a failure', () => {
    const view = describeApplyToMachineSummary(
      complete([
        {
          id: 'alpha',
          outcome: 'failed',
          failedRoles: [{ role: 'planner', reason: 'Model unavailable on this machine' }],
        },
      ])
    );

    expect(view.countsLine).toBe('No chatrooms changed');
    expect(view.hasFailure).toBe(true);
  });

  it('treats a changed target with a failed role as a failure', () => {
    const view = describeApplyToMachineSummary(
      complete([
        {
          id: 'alpha',
          outcome: 'updated',
          failedRoles: [{ role: 'builder', reason: 'This role runs a custom agent' }],
        },
      ])
    );

    expect(view.hasFailure).toBe(true);
    expect(view.countsLine).toBe('1 chatroom changed');
  });

  it('labels every outcome and uses the theme token per outcome', () => {
    const outcomes: [ApplyToMachineTargetOutcome, string, string][] = [
      ['team_switched', 'TEAM SWITCHED', 'text-chatroom-status-info'],
      ['updated', 'UPDATED', 'text-chatroom-status-success'],
      ['restarted', 'RESTARTED', 'text-chatroom-status-info'],
      ['saved', 'SAVED', 'text-chatroom-status-success'],
      ['failed', 'FAILED', 'text-chatroom-status-error'],
      ['skipped', 'SKIPPED', 'text-chatroom-text-muted'],
      ['unchanged', 'UNCHANGED', 'text-chatroom-text-muted'],
    ];
    const view = describeApplyToMachineSummary(
      complete(outcomes.map(([outcome], index) => ({ id: `room-${index}`, outcome })))
    );

    expect(view.rows.map((row) => row.label)).toEqual(outcomes.map(([, label]) => label));
    expect(view.rows.map((row) => row.labelClassName)).toEqual(outcomes.map(([, , cls]) => cls));
  });

  it('keeps the failed-role reasons and the skipped reason verbatim', () => {
    const view = describeApplyToMachineSummary(
      complete([
        {
          id: 'alpha',
          outcome: 'failed',
          reason: 'Role could not be saved',
          failedRoles: [{ role: 'planner', reason: 'Model unavailable on this machine' }],
        },
        {
          id: 'beta',
          outcome: 'skipped',
          reason: 'Changed while you were reviewing — skipped.',
        },
      ])
    );

    expect(view.rows[0]?.reason).toBe('Role could not be saved');
    expect(view.rows[0]?.reasonClassName).toBe('text-chatroom-status-error');
    expect(view.rows[0]?.failedRoles).toEqual([
      { role: 'planner', reason: 'Model unavailable on this machine' },
    ]);
    expect(view.rows[1]?.reason).toBe('Changed while you were reviewing — skipped.');
    expect(view.rows[1]?.reasonClassName).toBe('text-chatroom-status-warning');
  });
});
