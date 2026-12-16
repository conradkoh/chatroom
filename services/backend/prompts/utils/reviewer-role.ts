/** Role name of the reviewer. Its rendered prompts reference log message ids only. */
const REVIEWER_ROLE = 'reviewer';

/** True when `role` is the reviewer (trimmed, case-insensitive). */
export function isReviewerRole(role: string): boolean {
  return role.trim().toLowerCase() === REVIEWER_ROLE;
}
