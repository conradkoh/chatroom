/** Flows owned by the upstream template repo. Downstream forks should not modify upstream specs without coordinating. */
export const TAG_UPSTREAM = '@upstream';

/** Fork-specific flows added by downstream consumers. */
export const TAG_DOWNSTREAM = '@downstream';

/**
 * Main flows that every pull request must guard: sign in, create a room, work in it,
 * read what came back, and keep its machines reachable. `pnpm e2e:main` selects them.
 */
export const TAG_MAIN = '@main';

/** Authentication-related flows. */
export const TAG_AUTH = '@auth';

/** Navigation/layout flows. */
export const TAG_NAV = '@nav';

/** Admin/system-administrator flows. */
export const TAG_ADMIN = '@admin';

/** Markdown editor / viewer demo flows. */
export const TAG_MARKDOWN = '@markdown';

/**
 * Tags for one case of a matrix loop. A loop that runs the same contract at several
 * viewports or team structures keeps one case in the pull-request gate; the rest run in
 * the nightly full suite.
 */
export function mainFlowTag(isMainFlow: boolean): string[] {
  return isMainFlow ? [TAG_MAIN] : [];
}
