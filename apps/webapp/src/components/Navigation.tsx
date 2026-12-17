'use client';

import { featureFlags } from '@workspace/backend/config/featureFlags';
import Link from 'next/link';
import { useMemo } from 'react';

import { Button } from '@/components/ui/button';
import { UserMenu } from '@/components/UserMenu';
import { useAuthState } from '@/modules/auth/AuthProvider';
import { useHeaderPortal } from '@/modules/header/HeaderPortalProvider';

// Brand label shown in the header. Keep as a single literal: scripts/branding.ts
// rewrites `const APP_SHORT_NAME = '...';` during branding setup.
const APP_SHORT_NAME = 'Chatroom';

/**
 * Main navigation header component with authentication state handling.
 * Implements Industrial Design System styling with portal support.
 */
export function Navigation() {
  const authState = useAuthState();
  const portalContent = useHeaderPortal();

  /**
   * Memoized authentication status to prevent unnecessary re-renders.
   */
  const authStatus = useMemo(() => {
    const isAuthenticated = authState?.state === 'authenticated';
    const isLoading = authState === undefined;
    return { isAuthenticated, isLoading };
  }, [authState]);

  const hideAppTitle = portalContent.hideAppTitle ?? false;
  const hideUserMenu = portalContent.hideUserMenu ?? false;

  return (
    <header
      data-app-navigation
      tabIndex={-1}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget || e.currentTarget.contains(e.target as Node)) {
          e.currentTarget.focus();
        }
      }}
      className="relative z-50 w-full shrink-0 border-b-2 border-chatroom-border bg-chatroom-bg-primary/95 supports-[backdrop-filter]:bg-chatroom-bg-primary/80 backdrop-blur-xl outline-none focus:outline-none focus-visible:outline-none"
    >
      <div className="flex h-14 items-center gap-3 px-4 sm:px-6">
        {/* Left section: Logo and portal content */}
        <div className="flex h-full shrink-0 items-center gap-4" data-testid="header-slot-left">
          {!hideAppTitle && (
            <Link
              href={authStatus.isAuthenticated ? '/app' : '/'}
              className="flex items-center whitespace-nowrap"
            >
              <span className="text-sm font-bold uppercase tracking-widest text-chatroom-text-primary">
                {APP_SHORT_NAME}
              </span>
            </Link>
          )}
          {/* Portal content injection point */}
          {portalContent.left}
        </div>

        {/* Center section: Portal content, constrained between the side sections */}
        {portalContent.center && (
          <div
            data-testid="header-slot-center"
            className="flex min-w-0 flex-1 items-center justify-center"
          >
            <div className="min-w-0 max-w-full">{portalContent.center}</div>
          </div>
        )}

        {/* Right section: Portal content and auth */}
        <div
          className="ml-auto flex h-full shrink-0 items-center gap-3"
          data-testid="header-slot-right"
        >
          {portalContent.right}
          {!hideUserMenu && _renderAuthSection(authStatus.isLoading, authStatus.isAuthenticated)}
        </div>
      </div>
    </header>
  );
}

/**
 * Renders the appropriate authentication section based on user state.
 * Uses Industrial Design System styling.
 */
function _renderAuthSection(isLoading: boolean, isAuthenticated: boolean) {
  if (isLoading) {
    return null;
  }

  if (isAuthenticated) {
    return <UserMenu />;
  }

  if (!featureFlags.disableLogin) {
    return (
      <Link href="/login">
        <Button
          size="sm"
          variant="outline"
          className="border-2 border-chatroom-border bg-transparent text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary text-xs font-bold uppercase tracking-wide"
        >
          Login
        </Button>
      </Link>
    );
  }

  return null;
}
