'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useMutation, useQuery } from 'convex/react';
import type { SessionId } from 'convex-helpers/server/sessions';
import { AlertCircle, Check, Loader2, Monitor, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useAuthState } from '@/modules/auth/AuthProvider';

/**
 * CLI Auth page - approves CLI device authorization requests
 */

interface AuthRequestDetails {
  found: boolean;
  status?: string;
  deviceName?: string;
  cliVersion?: string;
  createdAt?: number;
  expiresAt?: number;
  isExpired?: boolean;
}

function CliAuthContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const authState = useAuthState();
  const requestId = searchParams.get('request');

  const [actionState, setActionState] = useState<'idle' | 'approving' | 'denying' | 'done'>('idle');
  const [result, setResult] = useState<{ success: boolean; message: string } | null>(null);

  // Get session ID from localStorage — cast once at the source
  const [sessionId, setSessionId] = useState<SessionId | null>(null);
  useEffect(() => {
    setSessionId(localStorage.getItem('sessionId') as SessionId | null);
  }, []);

  // Query auth request details
  const requestDetails = useQuery(
    api.cliAuth?.getAuthRequestDetails,
    requestId ? { requestId } : 'skip'
  ) as AuthRequestDetails | undefined;

  // Mutations
  const approveRequest = useMutation(api.cliAuth?.approveAuthRequest);
  const denyRequest = useMutation(api.cliAuth?.denyAuthRequest);

  const handleApprove = useCallback(async () => {
    if (!requestId || !sessionId) return;

    setActionState('approving');
    try {
      const result = await approveRequest({ requestId, sessionId });
      if (result.success) {
        setResult({
          success: true,
          message: 'CLI authorized successfully! You can close this window.',
        });
      } else {
        setResult({ success: false, message: result.error || 'Failed to approve request' });
      }
    } catch (error) {
      const err = error as Error;
      setResult({ success: false, message: err.message });
    }
    setActionState('done');
  }, [requestId, sessionId, approveRequest]);

  const handleDeny = useCallback(async () => {
    if (!requestId || !sessionId) return;

    setActionState('denying');
    try {
      const result = await denyRequest({ requestId, sessionId });
      if (result.success) {
        setResult({ success: true, message: 'CLI authorization denied.' });
      } else {
        setResult({ success: false, message: result.error || 'Failed to deny request' });
      }
    } catch (error) {
      const err = error as Error;
      setResult({ success: false, message: err.message });
    }
    setActionState('done');
  }, [requestId, sessionId, denyRequest]);

  // Redirect to login if not authenticated
  useEffect(() => {
    if (authState?.state === 'unauthenticated' && requestId) {
      // Redirect to login with return URL
      router.push(`/login?redirect=${encodeURIComponent(`/cli-auth?request=${requestId}`)}`);
    }
  }, [authState, requestId, router]);

  // Loading state
  if (authState === undefined || requestDetails === undefined) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="flex flex-col items-center gap-2">
          <Loader2 className="h-8 w-8 animate-spin motion-reduce:animate-none text-chatroom-accent" />
          <p className="text-sm text-chatroom-text-muted">Loading...</p>
        </div>
      </main>
    );
  }

  // No request ID
  if (!requestId) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="w-full max-w-md">
          <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-8 shadow-sm text-center space-y-4">
            <AlertCircle className="mx-auto h-12 w-12 text-chatroom-text-muted" />
            <h1 className="text-xl font-semibold">Missing Request ID</h1>
            <p className="text-chatroom-text-muted">
              No authorization request specified. Please use the link from your CLI.
            </p>
          </div>
        </div>
      </main>
    );
  }

  // Request not found
  if (!requestDetails.found) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="w-full max-w-md">
          <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-8 shadow-sm text-center space-y-4">
            <AlertCircle className="mx-auto h-12 w-12 text-chatroom-status-error" />
            <h1 className="text-xl font-semibold">Request Not Found</h1>
            <p className="text-chatroom-text-muted">
              This authorization request doesn't exist or has already been processed.
            </p>
          </div>
        </div>
      </main>
    );
  }

  // Request expired
  if (requestDetails.isExpired || requestDetails.status === 'expired') {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="w-full max-w-md">
          <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-8 shadow-sm text-center space-y-4">
            <AlertCircle className="mx-auto h-12 w-12 text-chatroom-text-muted" />
            <h1 className="text-xl font-semibold">Request Expired</h1>
            <p className="text-chatroom-text-muted">
              This authorization request has expired. Please run{' '}
              <code className="bg-chatroom-bg-tertiary px-1 rounded-none">chatroom auth login</code>{' '}
              again.
            </p>
          </div>
        </div>
      </main>
    );
  }

  // 1) Local result wins (success or error from THIS session's action)
  if (result) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="w-full max-w-md">
          <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-8 shadow-sm text-center space-y-4">
            {result.success ? (
              <Check className="mx-auto h-12 w-12 text-chatroom-status-success" />
            ) : (
              <AlertCircle className="mx-auto h-12 w-12 text-chatroom-status-error" />
            )}
            <h1 className="text-xl font-semibold">{result.success ? 'Done!' : 'Error'}</h1>
            <p className="text-chatroom-text-muted">{result.message}</p>
          </div>
        </div>
      </main>
    );
  }

  // 2) Currently driving an action — don't fall through to "Already Approved"
  if (actionState === 'approving' || actionState === 'denying') {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="flex flex-col items-center gap-2">
          <Loader2 className="h-8 w-8 animate-spin motion-reduce:animate-none text-chatroom-accent" />
          <p className="text-sm text-chatroom-text-muted">
            {actionState === 'approving' ? 'Approving...' : 'Denying...'}
          </p>
        </div>
      </main>
    );
  }

  // 3) Stale URL — request was already processed in a PRIOR session
  if (requestDetails.status !== 'pending') {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
        <div className="w-full max-w-md">
          <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-8 shadow-sm text-center space-y-4">
            {requestDetails.status === 'approved' ? (
              <>
                <Check className="mx-auto h-12 w-12 text-chatroom-status-success" />
                <h1 className="text-xl font-semibold">Already Approved</h1>
                <p className="text-chatroom-text-muted">
                  This authorization request has already been approved.
                </p>
              </>
            ) : (
              <>
                <X className="mx-auto h-12 w-12 text-chatroom-status-error" />
                <h1 className="text-xl font-semibold">Already Denied</h1>
                <p className="text-chatroom-text-muted">This authorization request was denied.</p>
              </>
            )}
          </div>
        </div>
      </main>
    );
  }

  // Pending - show approval UI
  const timeRemaining = requestDetails.expiresAt
    ? Math.max(0, Math.round((requestDetails.expiresAt - Date.now()) / 1000))
    : 0;

  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold">Authorize CLI</h1>
          <p className="text-sm text-chatroom-text-muted">
            A CLI tool is requesting access to your account
          </p>
        </div>

        <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-6 shadow-sm space-y-6">
          {/* Device Info */}
          <div className="flex items-start gap-4">
            <div className="p-3 bg-chatroom-bg-tertiary rounded-none">
              <Monitor className="h-6 w-6 text-chatroom-text-muted" />
            </div>
            <div className="flex-1 space-y-1">
              <h3 className="font-medium">Device Details</h3>
              <p className="text-sm text-chatroom-text-muted">
                {requestDetails.deviceName || 'Unknown Device'}
              </p>
              {requestDetails.cliVersion && (
                <p className="text-xs text-chatroom-text-muted">
                  CLI Version: {requestDetails.cliVersion}
                </p>
              )}
            </div>
          </div>

          {/* Time remaining */}
          <div className="text-center text-sm text-chatroom-text-muted">
            Request expires in {Math.floor(timeRemaining / 60)}:
            {String(timeRemaining % 60).padStart(2, '0')}
          </div>

          {/* Action buttons */}
          <div className="flex gap-3">
            <Button
              variant="outline"
              className="flex-1"
              onClick={handleDeny}
              disabled={actionState !== 'idle'}
            >
              <X className="h-4 w-4 mr-2" />
              Deny
            </Button>
            <Button className="flex-1" onClick={handleApprove} disabled={actionState !== 'idle'}>
              <Check className="h-4 w-4 mr-2" />
              Approve
            </Button>
          </div>
        </div>

        <p className="text-center text-xs text-chatroom-text-muted">
          Only approve if you initiated this request from your CLI.
        </p>
      </div>
    </main>
  );
}

export default function CliAuthPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
          <div className="flex flex-col items-center gap-2">
            <Loader2 className="h-8 w-8 animate-spin motion-reduce:animate-none text-chatroom-accent" />
            <p className="text-sm text-chatroom-text-muted">Loading...</p>
          </div>
        </main>
      }
    >
      <CliAuthContent />
    </Suspense>
  );
}
