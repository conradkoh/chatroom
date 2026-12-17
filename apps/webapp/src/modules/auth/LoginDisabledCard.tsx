import { AlertCircle } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';

/**
 * The shared login-disabled card. Both /login and /login/code render it so the
 * two routes stay visually identical when the feature flag is on. Children are
 * optional extra content, such as the decoded ?error= alert on /login.
 */
export function LoginDisabledCard({
  message,
  children,
}: {
  message: string;
  children?: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4 md:p-24">
      <div className="w-full max-w-md space-y-6">
        {children}
        <div className="bg-chatroom-bg-surface border border-chatroom-border rounded-none p-8 shadow-sm">
          <div className="space-y-6 text-center">
            <div className="space-y-2">
              <AlertCircle className="mx-auto h-16 w-16 text-chatroom-text-muted/60" />
              <h1 className="text-2xl font-semibold">Login Disabled</h1>
              <p className="text-chatroom-text-muted">{message}</p>
            </div>
            <div className="pt-4">
              <Link href="/">
                <Button variant="outline" className="w-full cursor-pointer">
                  Return to Home
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
