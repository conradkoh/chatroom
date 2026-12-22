/**
 * Outcome of one daemon-side queue promotion request for a room.
 *
 * The daemon owns the active-task guard: it reports `requested: false` and
 * leaves the ingress mutation uncalled when its durable task store holds an
 * active task in the room. Otherwise it reports what the ingress mutation
 * returned. A gateway failure is logged and reported as not promoted.
 */
export type PromotionRequestOutcome =
  | { readonly requested: false; readonly reason: 'active_task_exists' }
  | { readonly requested: true; readonly promoted: boolean; readonly reason: string };
