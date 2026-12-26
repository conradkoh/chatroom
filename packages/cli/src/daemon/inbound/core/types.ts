/** Removes one listener from a feed. A second call is a no-op. */
export type Unsubscribe = () => void;

/**
 * Validates and normalizes one wire payload at the Convex boundary.
 * Return null or throw to reject the payload; the last accepted state stays.
 */
export type ConvexPayloadParser<TPayload> = (raw: unknown) => TPayload | null;
