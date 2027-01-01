/**
 * Page kinds for the session-based timeline pagination.
 * `PageKind` is the vocabulary the conversation hook uses to name the selected page.
 */
export type PageKind = 'session' | 'pre-session' | 'none';

/** Stable page id for the pre-session page. The hyphen cannot occur in a Convex id. */
export const PRE_SESSION_PAGE_ID = 'pre-session';
