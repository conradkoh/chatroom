/**
 * Auth-Login-Url Deps — dependency interfaces for the auth login-url command.
 *
 * The command needs an authenticated CLI session, one backend mutation, the
 * webapp origin environment, and a clock for the expiry line.
 */

/** The resolved CLI identity that owns the generated code. */
export interface LoginUrlAuthContext {
  sessionId: string;
  userName?: string | undefined;
}

/** Input accepted by the backend code-creation mutation. */
export interface CreateLoginCodeArgs {
  sessionId: string;
}

/** The response of auth.createLoginCode. */
export interface CreateLoginCodeResult {
  success: boolean;
  code: string;
  expiresAt: number;
}

/** External dependencies for authLoginUrl. */
export interface AuthLoginUrlDeps {
  auth: {
    requireAuth: () => Promise<LoginUrlAuthContext>;
  };
  backend: {
    createLoginCode: (args: CreateLoginCodeArgs) => Promise<CreateLoginCodeResult>;
  };
  process: {
    env: Record<string, string | undefined>;
    exit: (code: number) => void;
  };
  now: () => number;
  formatTime: (epochMs: number) => string;
}
