/**
 * Page kinds for the session-based timeline pagination and the one visible label per kind.
 * `PageKind` is the only vocabulary the navigator uses to name the selected page.
 */
export type PageKind = 'session' | 'pre-session' | 'none';

/** Visible label of a conversation-session page. */
// fallow-ignore-next-line unused-export
export const SESSION_PAGE_LABEL = 'Session';
/** Visible label of the page that holds the rows before the first New Session marker. */
// fallow-ignore-next-line unused-export
export const PRE_SESSION_PAGE_LABEL = 'Before first session';
/** Stable page id for the pre-session page. The hyphen cannot occur in a Convex id. */
export const PRE_SESSION_PAGE_ID = 'pre-session';

/** Band text for a page kind. Returns '' when no page exists yet. */
export function getPageLabel(kind: PageKind): string {
  if (kind === 'session') return SESSION_PAGE_LABEL;
  if (kind === 'pre-session') return PRE_SESSION_PAGE_LABEL;
  return '';
}
