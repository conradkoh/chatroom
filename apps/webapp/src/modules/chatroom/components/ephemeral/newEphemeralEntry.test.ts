import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';
import { describe, expect, it } from 'vitest';

import { ELIGIBILITY_REASON_LABELS } from './ephemeralCopy';
import { listingNewEphemeralEntryState, newEphemeralEntryState } from './newEphemeralEntry';

const PARENT_ID = 'parent-1' as EphemeralEligibility['parentChatroomId'];

const ELIGIBLE: EphemeralEligibility = {
  eligible: true,
  parentChatroomId: PARENT_ID,
  targetHostId: 'host-1',
  sourceMachineId: 'machine-1',
  sourceWorkingDir: '/repo',
};

function ineligible(
  reason: 'not-main' | 'workspace-missing' | 'host-offline' | 'host-unbound'
): EphemeralEligibility {
  return { eligible: false, reason, parentChatroomId: PARENT_ID };
}

describe('newEphemeralEntryState', () => {
  it('hides the title-menu item at 1024px and wider', () => {
    expect(newEphemeralEntryState({ isDesktopViewport: true, eligibility: ELIGIBLE })).toEqual({
      menuItemVisible: false,
      disabled: false,
    });
  });

  it('hides the menu item and keeps the sheet action enabled while the eligibility read loads', () => {
    expect(newEphemeralEntryState({ isDesktopViewport: false, eligibility: undefined })).toEqual({
      menuItemVisible: false,
      disabled: false,
    });
  });

  it('hides the item for not-main', () => {
    expect(
      newEphemeralEntryState({ isDesktopViewport: false, eligibility: ineligible('not-main') })
    ).toEqual({ menuItemVisible: false, disabled: false });
  });

  it('shows the item enabled when eligible', () => {
    expect(newEphemeralEntryState({ isDesktopViewport: false, eligibility: ELIGIBLE })).toEqual({
      menuItemVisible: true,
      disabled: false,
    });
  });

  it('shows the item disabled with the host-offline reason', () => {
    expect(
      newEphemeralEntryState({
        isDesktopViewport: false,
        eligibility: ineligible('host-offline'),
      })
    ).toEqual({
      menuItemVisible: true,
      disabled: true,
      reason: 'The workspace host is offline.',
    });
  });

  it('shows the item disabled with the workspace-missing reason', () => {
    expect(
      newEphemeralEntryState({
        isDesktopViewport: false,
        eligibility: ineligible('workspace-missing'),
      })
    ).toEqual({
      menuItemVisible: true,
      disabled: true,
      reason: 'This chatroom has no workspace to copy.',
    });
  });

  it('shows the item disabled with the host-unbound reason', () => {
    expect(
      newEphemeralEntryState({
        isDesktopViewport: false,
        eligibility: ineligible('host-unbound'),
      })
    ).toEqual({
      menuItemVisible: true,
      disabled: true,
      reason: 'The workspace host does not report its machine id.',
    });
  });
});

describe('listingNewEphemeralEntryState', () => {
  it('hides the listing item while eligibility loads', () => {
    expect(listingNewEphemeralEntryState(undefined)).toEqual({
      menuItemVisible: false,
      disabled: false,
    });
  });

  it('hides the listing item for not-main', () => {
    expect(listingNewEphemeralEntryState(ineligible('not-main'))).toEqual({
      menuItemVisible: false,
      disabled: false,
    });
  });

  it('shows the listing item enabled with no reason when eligible', () => {
    expect(listingNewEphemeralEntryState(ELIGIBLE)).toEqual({
      menuItemVisible: true,
      disabled: false,
    });
  });

  for (const reason of ['workspace-missing', 'host-offline', 'host-unbound'] as const) {
    it(`shows the listing item disabled with the ${reason} reason`, () => {
      expect(listingNewEphemeralEntryState(ineligible(reason))).toEqual({
        menuItemVisible: true,
        disabled: true,
        reason: ELIGIBILITY_REASON_LABELS[reason],
      });
    });
  }

  it('matches the mobile title-menu rule for every eligibility input', () => {
    const inputs = [
      undefined,
      ELIGIBLE,
      ineligible('not-main'),
      ineligible('workspace-missing'),
      ineligible('host-offline'),
      ineligible('host-unbound'),
    ];
    for (const eligibility of inputs) {
      expect(listingNewEphemeralEntryState(eligibility)).toEqual(
        newEphemeralEntryState({ isDesktopViewport: false, eligibility })
      );
    }
  });

  it('has no viewport gate: the desktop title-menu rule still hides while the listing shows', () => {
    expect(newEphemeralEntryState({ isDesktopViewport: true, eligibility: ELIGIBLE })).toEqual({
      menuItemVisible: false,
      disabled: false,
    });
    expect(listingNewEphemeralEntryState(ELIGIBLE)).toEqual({
      menuItemVisible: true,
      disabled: false,
    });
  });
});
