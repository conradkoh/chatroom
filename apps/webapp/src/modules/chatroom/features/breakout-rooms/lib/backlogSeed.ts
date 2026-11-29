import type { Id } from '@workspace/backend/convex/_generated/dataModel';

import type { BreakoutRoomSeed } from './breakoutCopy';

/** Matches the name input's `maxLength`. */
const BACKLOG_SEED_TITLE_MAX = 100;
/** Used when the content has no plain-text line (fence-only or whitespace-only content). */
const BACKLOG_SEED_FALLBACK_TITLE = 'Backlog item';

/** Leading markdown block markers: headings, quotes, bullets, ordered items, task boxes. */
const LEADING_BLOCK_MARKER = /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+|\[[ xX]\]\s+)+/;
const FENCE_LINE = /^\s*```/;

function toPlainLine(line: string): string {
  const withoutMarker = line.replace(LEADING_BLOCK_MARKER, '');
  const withoutLinks = withoutMarker.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  return withoutLinks
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateTitle(title: string): string {
  return title.length > BACKLOG_SEED_TITLE_MAX
    ? `${title.slice(0, BACKLOG_SEED_TITLE_MAX - 1).trimEnd()}…`
    : title;
}

/**
 * The item's display title: the first line that survives markdown stripping, collapsed and
 * truncated with an ellipsis. Fence markers themselves are skipped; a code line inside the
 * fence is still text. A deployed room is named after its task, so this is also the name prefill.
 */
function breakoutSeedTitle(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    if (FENCE_LINE.test(line)) continue;
    const plain = toPlainLine(line);
    if (plain.length > 0) return truncateTitle(plain);
  }
  return BACKLOG_SEED_FALLBACK_TITLE;
}

export function breakoutSeedFromItem(item: {
  _id: Id<'chatroom_backlog'>;
  content: string;
}): BreakoutRoomSeed {
  return { backlogItemId: item._id, title: breakoutSeedTitle(item.content) };
}
