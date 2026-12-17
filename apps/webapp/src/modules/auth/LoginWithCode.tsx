'use client';

import { api } from '@workspace/backend/convex/_generated/api';
import { useSessionMutation } from 'convex-helpers/react/sessions';
import { AlertCircle, Check, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatCodeInputValue } from '@/modules/auth/formatCodeInput';
import {
  clearLoginLinkFragment,
  formatRetryWait,
  loginLinkFailureMessage,
  mapVerifyFailure,
  type LoginCodeFailure,
  type LoginLinkIntent,
} from '@/modules/auth/loginLink';

type FailureOrigin = 'link' | 'manual';

type FailedPhase = {
  kind: 'failed';
  origin: FailureOrigin;
  failure: LoginCodeFailure;
  message: string;
  retryAfter?: number | undefined;
};

type LoginPhase =
  | { kind: 'idle' }
  | { kind: 'verifying'; origin: FailureOrigin }
  | { kind: 'success'; name: string }
  | FailedPhase;

type VerifyResult = {
  message: string;
  reason?: string | undefined;
  retryAfter?: number | undefined;
  user?: { name: string } | undefined;
};

const SUCCESS_REDIRECT_DELAY_MS = 1000;

/** Normalizes a typed or linked code to the 8-character wire form. */
function normalizeCode(rawCode: string): string {
  return rawCode.replace(/-/g, '').trim().toUpperCase();
}

/** Manual entry shows its own network copy; a link failure uses the link copy. */
function manualMessage(origin: FailureOrigin, message: string): string {
  return origin === 'manual' ? message : '';
}

function failurePhase(origin: FailureOrigin, result: VerifyResult): FailedPhase {
  return {
    kind: 'failed',
    origin,
    failure: mapVerifyFailure(result.reason),
    message: result.message,
    retryAfter: result.retryAfter,
  };
}

/** The phase a component starts in before any verification runs. */
function initialPhase(linkIntent: LoginLinkIntent | null): LoginPhase {
  if (linkIntent === null) return { kind: 'idle' };
  if (linkIntent.kind === 'malformed') {
    return {
      kind: 'failed',
      origin: 'link',
      failure: 'malformed',
      message: loginLinkFailureMessage('malformed') ?? '',
    };
  }
  return { kind: 'verifying', origin: 'link' };
}

/** Link failures render fixed copy; manual failures render the backend message. */
function failureCopyFor(failure: FailedPhase): string {
  if (failure.origin === 'manual') return failure.message;
  return loginLinkFailureMessage(failure.failure) ?? failure.message;
}

/** Returns the field error for a manual submit, or null when the code is complete. */
function validateCode(code: string): string | null {
  const cleanCode = code.replace(/-/g, '').trim();
  if (cleanCode.length === 0) return 'Please enter your login code';
  if (cleanCode.length !== 8) {
    return `Code must be 8 characters. You entered ${cleanCode.length} character${cleanCode.length !== 1 ? 's' : ''}.`;
  }
  return null;
}

function VerifyingStatus() {
  return (
    <div
      id="code-status"
      role="status"
      className="flex items-center gap-2 text-sm text-chatroom-text-muted"
    >
      <Loader2
        className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none text-chatroom-accent"
        aria-hidden="true"
      />
      <span>Signing you in...</span>
    </div>
  );
}

function SuccessStatus({ name }: { name: string }) {
  return (
    <div id="code-status" role="status" className="flex items-start gap-2 text-sm">
      <Check className="mt-0.5 h-4 w-4 shrink-0 text-chatroom-status-success" aria-hidden="true" />
      <span>Signed in as {name}. Redirecting to the app...</span>
    </div>
  );
}

function FailureAlert({ failure, copy }: { failure: FailedPhase; copy: string }) {
  return (
    <Alert id="code-status" variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertDescription>
        <p>{copy}</p>
        {failure.failure === 'rate_limited' && failure.retryAfter !== undefined && (
          <p className="mt-1 font-mono text-xs tabular-nums">
            Try again in {formatRetryWait(failure.retryAfter)}.
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** The status row is the first child of the form in every non-idle phase. */
function LoginStatus({ phase }: { phase: LoginPhase }) {
  if (phase.kind === 'verifying') return <VerifyingStatus />;
  if (phase.kind === 'success') return <SuccessStatus name={phase.name} />;
  if (phase.kind !== 'failed') return null;
  return <FailureAlert failure={phase} copy={failureCopyFor(phase)} />;
}

/** The form's only public contract: the route passes a link intent once. */
export interface LoginWithCodeProps {
  /** null or undefined means manual entry. */
  linkIntent?: LoginLinkIntent | null;
}

/**
 * Displays login form for users to authenticate using temporary login codes.
 *
 * A one-time link carries a code in the fragment. The form verifies it once,
 * clears the fragment, and renders one explicit state per backend outcome.
 * The manual form stays as the fallback and is prefilled after a failed link.
 *
 * Design: Minimal and clean, matching the main login page aesthetic.
 * The input uses monospace font with centered text for code entry.
 */
// One phase machine: fragment verification, manual fallback, and the success dwell
// share the same state contract, so the branches stay in one component.
// fallow-ignore-next-line complexity
export function LoginWithCode({ linkIntent = null }: LoginWithCodeProps) {
  const router = useRouter();
  const verifyLoginCode = useSessionMutation(api.auth.verifyLoginCode);
  const inputRef = useRef<HTMLInputElement>(null);
  const startedLinkRef = useRef(false);

  const [code, setCode] = useState(() =>
    linkIntent === null ? '' : formatCodeInputValue(linkIntent.code)
  );
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [phase, setPhase] = useState<LoginPhase>(() => initialPhase(linkIntent));

  const submit = useCallback(
    async (rawCode: string, origin: FailureOrigin) => {
      setFieldError(null);
      setPhase({ kind: 'verifying', origin });
      try {
        const result: VerifyResult = await verifyLoginCode({ code: normalizeCode(rawCode) });
        setPhase(
          result.user ? { kind: 'success', name: result.user.name } : failurePhase(origin, result)
        );
      } catch (error) {
        console.error('Failed to verify login code:', error);
        setPhase({
          kind: 'failed',
          origin,
          failure: 'network',
          message: manualMessage(origin, 'Failed to verify code. Please try again.'),
        });
      }
    },
    [verifyLoginCode]
  );

  // Verify a link once per page load. Clear the fragment before the mutation call.
  useEffect(() => {
    if (linkIntent?.kind !== 'valid' || startedLinkRef.current) return;
    startedLinkRef.current = true;
    clearLoginLinkFragment();
    void submit(linkIntent.code, 'link');
  }, [linkIntent, submit]);

  // Keep focus on the manual form only. Do not steal focus from a disabled link field.
  useEffect(() => {
    if (linkIntent === null) inputRef.current?.focus();
  }, [linkIntent]);

  // Show the success copy for 1000 ms, then replace the route so Back skips the used link.
  useEffect(() => {
    if (phase.kind !== 'success') return;
    const timer = setTimeout(() => router.replace('/app'), SUCCESS_REDIRECT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [phase, router]);

  const isBusy = phase.kind === 'verifying';
  const isSuccess = phase.kind === 'success';
  const failure = phase.kind === 'failed' ? phase : null;
  const failureCopy = failure ? failureCopyFor(failure) : null;
  const hideForm = failure?.failure === 'disabled';
  // The helper row is empty outside idle, so only the status row changes height.
  const showHint = phase.kind === 'idle';
  const describedBy = fieldError ? 'code-error' : showHint ? 'code-hint' : 'code-status';

  const handleCodeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setFieldError(null);
    setPhase((current) => (current.kind === 'failed' ? { kind: 'idle' } : current));
    setCode(formatCodeInputValue(e.target.value));
  }, []);

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (isBusy || isSuccess) return;
      const error = validateCode(code);
      if (error) {
        setFieldError(error);
        return;
      }
      void submit(code, 'manual');
    },
    [code, isBusy, isSuccess, submit]
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-4" aria-busy={isBusy}>
      <LoginStatus phase={phase} />

      {!hideForm && (
        <>
          <div className="space-y-2">
            <Input
              ref={inputRef}
              id="login-code"
              type="text"
              placeholder="XXXX-XXXX"
              value={code}
              onChange={handleCodeChange}
              className="text-center font-mono text-lg tracking-widest"
              maxLength={9}
              autoComplete="off"
              disabled={isBusy || isSuccess}
              aria-label="Enter login code"
              aria-describedby={describedBy}
              aria-invalid={fieldError || failureCopy ? true : undefined}
            />
            <div className="min-h-4">
              {fieldError ? (
                <p
                  id="code-error"
                  className="text-sm text-chatroom-status-error text-center"
                  role="alert"
                >
                  {fieldError}
                </p>
              ) : showHint ? (
                <p id="code-hint" className="text-xs text-chatroom-text-muted text-center">
                  Enter the 8-character code from your other device
                </p>
              ) : null}
            </div>
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={isBusy || isSuccess}
            aria-busy={isBusy}
          >
            Continue
          </Button>

          <div className="pt-2 space-y-1 text-xs text-chatroom-text-muted text-center">
            <p>Generate a code from your Profile settings on your logged-in device.</p>
            <p>Codes are case-insensitive and valid for 1 minute.</p>
          </div>
        </>
      )}
    </form>
  );
}
