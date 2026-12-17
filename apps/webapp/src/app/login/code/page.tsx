'use client';

import { featureFlags } from '@workspace/backend/config/featureFlags';
import type { AuthState } from '@workspace/backend/modules/auth/types/AuthState';
import { ChevronLeft, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type MutableRefObject, useEffect, useRef, useState } from 'react';

import { useAuthState } from '@/modules/auth/AuthProvider';
import { LoginDisabledCard } from '@/modules/auth/LoginDisabledCard';
import {
  clearLoginLinkFragment,
  readLoginLinkIntent,
  type LoginLinkIntent,
} from '@/modules/auth/loginLink';
import { LoginWithCode } from '@/modules/auth/LoginWithCode';

type EntryAuth = 'pending' | 'anonymous' | 'authenticated';

/** Decides the entry auth once, so a later successful verification cannot race the redirect. */
function decideEntryAuth(
  ref: MutableRefObject<EntryAuth>,
  authState: AuthState | undefined
): EntryAuth {
  if (ref.current === 'pending' && authState !== undefined) {
    ref.current = authState.state === 'authenticated' ? 'authenticated' : 'anonymous';
  }
  return ref.current;
}

/** The existing loading shell, shown until the entry auth decision resolves. */
function LoadingShell() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
      <div className="flex flex-col items-center gap-2">
        <Loader2 className="h-8 w-8 animate-spin motion-reduce:animate-none text-chatroom-accent" />
        <p className="text-sm text-chatroom-text-muted">Loading...</p>
      </div>
    </main>
  );
}

/**
 * Login code page. Accepts a manual 8-character code, or a one-time link code
 * from /login/code#code=... that is verified once and removed from the URL.
 */
export default function LoginCodePage() {
  const router = useRouter();
  const authState = useAuthState();
  const [linkIntent] = useState<LoginLinkIntent | null>(readLoginLinkIntent);
  const entryAuthRef = useRef<EntryAuth>('pending');
  const entryAuth = decideEntryAuth(entryAuthRef, authState);

  // Remove the fragment after render. The initializer only reads, so Strict Mode's
  // double invocation returns the same intent and the removal stays idempotent.
  useEffect(() => {
    // eslint-disable-next-line react-you-might-not-need-an-effect/no-event-handler -- fragment cleanup is a DOM side effect; doing it during render would break Strict Mode purity
    if (linkIntent) clearLoginLinkFragment();
  }, [linkIntent]);

  useEffect(() => {
    if (entryAuth === 'authenticated') router.push('/app');
  }, [entryAuth, router]);

  if (entryAuth !== 'anonymous') return <LoadingShell />;

  if (featureFlags.disableLogin) {
    return <LoginDisabledCard message="Login is disabled on this deployment." />;
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
      <div className="w-full max-w-md space-y-6">
        {/* Header */}
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold">Enter Login Code</h1>
          <p className="text-sm text-chatroom-text-muted">
            Use a temporary code from your other device
          </p>
        </div>

        {/* Form Card */}
        <div className="bg-chatroom-bg-surface border-2 border-chatroom-border rounded-none p-6">
          <LoginWithCode linkIntent={linkIntent} />
        </div>

        {/* Back Link */}
        <div className="text-center">
          <Link
            href="/login"
            className="inline-flex items-center gap-1 text-sm text-chatroom-text-muted hover:text-chatroom-text-primary transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
            Back to login options
          </Link>
        </div>
      </div>
    </main>
  );
}
