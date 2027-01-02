'use client';

import { Suspense } from 'react';

import { PageSpinner } from '@/components/ui/spinner';
import { AuthErrorBoundary } from '@/modules/auth/AuthErrorBoundary';
import { RequireLogin } from '@/modules/auth/RequireLogin';
import { ChatroomSwitcher } from '@/modules/chatroom/components/ChatroomSwitcher';
import { GlobalNotificationListener } from '@/modules/chatroom/components/GlobalNotificationListener';
import { NotificationBlockedNotice } from '@/modules/chatroom/components/NotificationBlockedNotice';
import { ChatroomListingProvider } from '@/modules/chatroom/context/ChatroomListingContext';
import { CommandDialogProvider } from '@/modules/chatroom/context/CommandDialogContext';
import { PrivacyModeProvider } from '@/modules/chatroom/context/PrivacyModeContext';

/**
 * Authenticated application layout.
 *
 * This layout provides a layered authentication system:
 * 1. RequireLogin - Primary auth gate, shows UnauthorizedPage if not logged in
 * 2. AuthErrorBoundary - Catches stale session errors and redirects to login
 * 3. PrivacyModeProvider - One persisted privacy mode preference for the tree
 * 4. ChatroomListingProvider - Chatroom data subscriptions (auth-gated)
 * 5. Suspense - Provides loading state while content loads
 *
 * The AuthErrorBoundary handles edge cases where the frontend auth state
 * is stale (says authenticated) but the backend rejects the session.
 * Instead of crashing, users are gracefully redirected to login.
 */
export default function AppLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <RequireLogin>
      <AuthErrorBoundary>
        <PrivacyModeProvider>
          <ChatroomListingProvider>
            <CommandDialogProvider>
              <Suspense fallback={null}>
                <ChatroomSwitcher />
              </Suspense>
              <GlobalNotificationListener />
              <NotificationBlockedNotice />
              <div className="flex min-h-0 flex-1 flex-col">
                <Suspense fallback={<PageSpinner />}>{children}</Suspense>
              </div>
            </CommandDialogProvider>
          </ChatroomListingProvider>
        </PrivacyModeProvider>
      </AuthErrorBoundary>
    </RequireLogin>
  );
}
