import type { ephemeralChildValidator } from '@workspace/backend/src/domain/usecase/chatroom/ephemeral-child';
import type { Infer } from 'convex/values';

/** One ephemeral child, derived from the query's `returns` validator. */
export type EphemeralChild = Infer<typeof ephemeralChildValidator>;
