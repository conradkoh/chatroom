/**
 * CLI- and daemon-side codes for the breakout gateway.
 *
 * These are **not** Convex `ConvexError` codes: nothing in the backend throws them, and they are
 * deliberately absent from `services/backend/config/errorCodes.ts`. The gateway reports them in
 * the same `{ ok: false, error }` body the Socket.IO acknowledgement uses, so a room agent sees the
 * same caller contract whether the handoff ran on the host or through the gateway.
 */

export const BREAKOUT_GATEWAY_ERROR_CODES = {
  unavailable: 'BREAKOUT_GATEWAY_UNAVAILABLE',
  unauthorized: 'BREAKOUT_GATEWAY_UNAUTHORIZED',
  badRequest: 'BREAKOUT_GATEWAY_BAD_REQUEST',
  payloadTooLarge: 'BREAKOUT_GATEWAY_PAYLOAD_TOO_LARGE',
} as const;

// fallow-ignore-next-line unused-type
export type BreakoutGatewayErrorCode =
  (typeof BREAKOUT_GATEWAY_ERROR_CODES)[keyof typeof BREAKOUT_GATEWAY_ERROR_CODES];
