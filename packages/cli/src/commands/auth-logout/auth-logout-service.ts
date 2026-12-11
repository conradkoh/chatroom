/**
 * AuthLogoutService — Effect Context.Service for auth-logout operations
 *
 * This service wraps local session storage operations (not Convex-related).
 * The backend call runs through BackendService.
 */

import type { SessionId } from 'convex-helpers/server/sessions';
import { Context, type Effect } from 'effect';

export interface AuthLogoutServiceShape {
  isAuthenticated: () => Effect.Effect<boolean>;
  clearAuthData: () => Effect.Effect<boolean>;
  getAuthFilePath: () => Effect.Effect<string>;
  getSessionId: () => Effect.Effect<SessionId | null>;
}

export class AuthLogoutService extends Context.Service<AuthLogoutService, AuthLogoutServiceShape>()(
  'AuthLogoutService'
) {}
