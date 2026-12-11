/**
 * Auth-Logout Deps — dependency interfaces for the auth-logout command.
 *
 * Uses backend mutation operations to revoke the server session, plus session
 * storage operations for reading the token and clearing auth data.
 */

import type { SessionId } from 'convex-helpers/server/sessions';

import type { BackendOps } from '../../infrastructure/deps/index.js';

/**
 * Session storage operations for auth-logout (read, clear, check, path).
 */
export interface AuthLogoutSessionOps {
  isAuthenticated: () => Promise<boolean>;
  clearAuthData: () => Promise<boolean>;
  getAuthFilePath: () => string;
  getSessionId: () => Promise<SessionId | null>;
}

/**
 * All external dependencies for the auth-logout command.
 */
export interface AuthLogoutDeps {
  backend: BackendOps;
  session: AuthLogoutSessionOps;
}
