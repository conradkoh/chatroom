/**
 * Outcome of one daemon-side queue promotion request for a room.
 *
 * The daemon pre-checks its durable task store and reports `requested: false`
 * with `active_task_exists` when that store holds an active task in the room.
 * Otherwise it flushes pending task projection facts; when facts still wait
 * after the flush it reports `requested: false` with `projection_pending` and
 * leaves the ingress mutation uncalled. Otherwise it reports what the ingress
 * mutation returned. A gateway failure is logged and reported as not promoted.
 */
export type PromotionRequestOutcome =
  | { readonly requested: false; readonly reason: 'active_task_exists' | 'projection_pending' }
  | { readonly requested: true; readonly promoted: boolean; readonly reason: string };
