/** Pure harness stream line shape and reader port. */

import type { HarnessHistoryQuery } from './harness-history-query.js';
import type { OutboundEvent } from './outbound-event.js';

export type HarnessStreamLine = Extract<OutboundEvent, { type: 'harness.stream' }>;

export type HarnessStreamReader = {
  listLines(opts?: HarnessHistoryQuery): HarnessStreamLine[];
};
