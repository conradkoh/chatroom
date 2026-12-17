// 1. Imports (external first, then internal)
import { api } from '@workspace/backend/convex/_generated/api';
import { fetchAction } from 'convex/nextjs';
import { Suspense } from 'react';

import { CallbackErrorCard } from '@/components/CallbackErrorCard';
import { CallbackSuccessCard } from '@/components/CallbackSuccessCard';
import { getOAuthCallbackReturnTo } from '@/modules/auth/google-oauth';
import { getGoogleOAuthUserFriendlyError } from '@/modules/auth/google-oauth-errors';

// 2. Public interfaces and types
export interface GoogleOAuthCallbackPageProps {
  searchParams: Promise<{
    code?: string;
    state?: string;
    error?: string;
    error_description?: string;
  }>;
}

export interface CallbackResult {
  success: boolean;
  flowType?: 'login' | 'connect';
  error?: string;
  userName?: string;
  returnTo?: string;
}

// 3. Internal interfaces and types (prefixed with _)
// None needed for this file

// 4. Main exported functions/components
/**
 * Unified Google OAuth callback page that processes the OAuth response server-side
 * and displays appropriate UI based on success or failure. This replaces the API route
 * approach for better user experience with proper error handling and UI.
 */
// fallow-ignore-next-line complexity
export default async function GoogleOAuthCallbackPage({
  searchParams,
}: GoogleOAuthCallbackPageProps) {
  const params = await searchParams;

  const returnTo = getOAuthCallbackReturnTo(params.state);

  // Handle OAuth errors from Google directly
  if (params.error) {
    console.error('OAuth error from Google:', params.error, params.error_description);

    const raw = [params.error, params.error_description].filter(Boolean).join(': ');
    const userFriendlyError = getGoogleOAuthUserFriendlyError(raw, 'login');

    return <CallbackErrorCard error={userFriendlyError} flowType="login" redirectTo={returnTo} />;
  }

  // Validate required parameters
  if (!params.code || !params.state) {
    console.error('Missing OAuth parameters:', { code: !!params.code, state: !!params.state });

    return (
      <CallbackErrorCard
        error="Missing required OAuth parameters. Please start the authentication process again."
        flowType="login"
        redirectTo={returnTo}
      />
    );
  }

  // Process the OAuth callback server-side
  let callbackResult: CallbackResult;

  try {
    const result = await fetchAction(api.auth.google.handleGoogleCallback, {
      code: params.code,
      state: params.state,
    });

    if (result.success) {
      // Log successful authentication for monitoring
      console.info('OAuth callback successful', {
        flowType: result.flowType,
        timestamp: Date.now(),
      });

      const flowReturnTo = getOAuthCallbackReturnTo(params.state, result.flowType);

      callbackResult = {
        success: true,
        flowType: result.flowType,
        returnTo: flowReturnTo,
        // Note: We don't have userName from the callback result currently
        // This could be enhanced in the future if needed
      };
    } else {
      // Handle Convex action failure
      console.error('OAuth callback failed:', result.error);

      const flowReturnTo = getOAuthCallbackReturnTo(params.state, result.flowType);

      callbackResult = {
        success: false,
        flowType: result.flowType,
        error: result.error,
        returnTo: flowReturnTo,
      };
    }
  } catch (error) {
    // Handle internal server error
    console.error('Internal server error during OAuth callback:', error);

    callbackResult = {
      success: false,
      error:
        error instanceof Error ? error.message : 'Unknown error occurred during authentication',
      returnTo: returnTo ?? '/login',
    };
  }

  // Return appropriate UI based on result
  if (callbackResult.success) {
    return (
      <Suspense fallback={<LoadingState />}>
        <CallbackSuccessCard
          flowType={callbackResult.flowType}
          userName={callbackResult.userName}
          redirectTo={callbackResult.returnTo}
          autoCloseDelay={3}
        />
      </Suspense>
    );
  }

  // Handle failure case
  return (
    <CallbackErrorCard
      error={callbackResult.error || 'Authentication failed'}
      flowType={callbackResult.flowType || 'login'}
      redirectTo={callbackResult.returnTo}
    />
  );
}

// 5. Internal helper functions (at bottom)
// None needed — using getGoogleOAuthUserFriendlyError from shared module

/**
 * Displays a loading state while processing the OAuth callback.
 */
function LoadingState() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6 text-center">
        <div className="space-y-4">
          <div className="mx-auto h-16 w-16 rounded-none bg-chatroom-status-info/10 flex items-center justify-center">
            <div className="h-8 w-8 animate-spin motion-reduce:animate-none rounded-none border-2 border-chatroom-status-info border-t-transparent" />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold text-chatroom-text-primary">Processing...</h1>
            <p className="text-chatroom-text-muted">Completing your authentication...</p>
          </div>
        </div>
      </div>
    </div>
  );
}
