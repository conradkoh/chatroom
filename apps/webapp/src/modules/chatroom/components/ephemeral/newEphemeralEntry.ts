// fallow-ignore-file unused-file
/**
 * Whether the mobile surfaces offer New Ephemeral Chatroom, and why the read
 * blocks it. The palette row has the same rule: hide on `not-main`, hide while
 * the read loads, and disable with ELIGIBILITY_REASON_LABELS otherwise.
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
  /** Render the title-menu item. False on desktop, while loading, and for `not-main`. */
  menuItemVisible: boolean;
  /** Disable the title-menu item and the sheet footer button. */
  disabled: boolean;
  /** The muted reason line under the control while `disabled` is true. */
  reason?: string;
}

// fallow-ignore-next-line complexity
export function newEphemeralEntryState({
  isDesktopViewport,
  eligibility,
}: NewEphemeralEntryInput): NewEphemeralEntryState {
  if (isDesktopViewport) return { menuItemVisible: false, disabled: false };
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
