/**
 * Whether a surface offers New Ephemeral Chatroom, and why the read blocks it.
 * The title menu adds a below-1024px gate; the `/app` listing menu has no
 * viewport gate. Both hide while the read loads and on `not-main`, and disable
 * with ELIGIBILITY_REASON_LABELS otherwise.
 */

import type { EphemeralEligibility } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-eligibility';

import { ELIGIBILITY_REASON_LABELS } from './ephemeralCopy';

export interface NewEphemeralEntryInput {
  /** True at 1024px and wider, where the title menu adds no ephemeral entry. */
  isDesktopViewport: boolean;
  /** The shared eligibility read. `undefined` while it loads. */
  eligibility: EphemeralEligibility | undefined;
}

export interface NewEphemeralEntryState {
  /** Render the menu item. False on the desktop title menu, while loading, and for `not-main`. */
  menuItemVisible: boolean;
  /** Disable the menu item and the sheet footer button. */
  disabled: boolean;
  /** The muted reason line under the control while `disabled` is true. */
  reason?: string;
}

// fallow-ignore-next-line complexity
function eligibilityEntryState(
  eligibility: EphemeralEligibility | undefined
): NewEphemeralEntryState {
  if (eligibility === undefined || eligibility.reason === 'not-main') {
    return { menuItemVisible: false, disabled: false };
  }
  if (eligibility.eligible) return { menuItemVisible: true, disabled: false };
  const reason =
    eligibility.reason === undefined ? undefined : ELIGIBILITY_REASON_LABELS[eligibility.reason];
  return reason === undefined
    ? { menuItemVisible: true, disabled: true }
    : { menuItemVisible: true, disabled: true, reason };
}

/** The `/app` listing actions menu item. Same rule, no viewport gate. */
export function listingNewEphemeralEntryState(
  eligibility: EphemeralEligibility | undefined
): NewEphemeralEntryState {
  return eligibilityEntryState(eligibility);
}

export function newEphemeralEntryState({
  isDesktopViewport,
  eligibility,
}: NewEphemeralEntryInput): NewEphemeralEntryState {
  if (isDesktopViewport) return { menuItemVisible: false, disabled: false };
  return eligibilityEntryState(eligibility);
}
