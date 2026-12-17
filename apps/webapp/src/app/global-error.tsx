'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="flex min-h-dvh items-center justify-center bg-chatroom-bg-primary p-4">
        <div className="w-full max-w-md space-y-4 text-center">
          <h2 className="text-2xl font-bold text-chatroom-text-primary">Something went wrong</h2>
          <p className="text-sm text-chatroom-text-muted">
            An unexpected error occurred. Please try refreshing the page.
          </p>
          <button
            onClick={() => reset()}
            className="rounded-none bg-chatroom-accent px-4 py-2 text-sm font-medium text-chatroom-bg-primary hover:bg-chatroom-accent/90"
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
