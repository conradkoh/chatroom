import { render, screen } from '@testing-library/react';
import type { Id } from '@workspace/backend/convex/_generated/dataModel';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Navigation } from './Navigation';

import { useAuthState } from '@/modules/auth/AuthProvider';
import { useHeaderPortal } from '@/modules/header/HeaderPortalProvider';

// Mock the auth module
vi.mock('@/modules/auth/AuthProvider', () => ({
  useAuthState: vi.fn(),
}));

// Mock next/link
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: { href: string; children: ReactNode } & ComponentProps<'a'>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

// Mock UserMenu component
vi.mock('@/components/UserMenu', () => ({
  UserMenu: () => <div data-testid="user-menu">User Menu</div>,
}));

// Mock feature flags
vi.mock('@workspace/backend/config/featureFlags', () => ({
  featureFlags: {
    disableLogin: false,
  },
}));

vi.mock('@/modules/header/HeaderPortalProvider', () => ({
  useHeaderPortal: vi.fn(() => ({
    left: null,
    center: null,
    right: null,
    hideAppTitle: false,
    hideUserMenu: false,
  })),
}));

describe('Navigation', () => {
  it('keeps the center header slot between fixed side slots', () => {
    vi.mocked(useAuthState).mockReturnValue(undefined);
    vi.mocked(useHeaderPortal).mockReturnValue({
      left: null,
      center: <div>Room name</div>,
      right: <button type="button">Right</button>,
      hideAppTitle: false,
      hideUserMenu: false,
    });

    render(<Navigation />);

    const left = screen.getByTestId('header-slot-left');
    const center = screen.getByTestId('header-slot-center');
    const right = screen.getByTestId('header-slot-right');
    expect(center).not.toHaveClass('absolute');
    expect(center).toHaveClass('min-w-0', 'flex-1');
    expect(right).toHaveClass('shrink-0');
    expect(left.compareDocumentPosition(center) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(center.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders login button when user is not authenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'unauthenticated',
      reason: 'test',
    });

    render(<Navigation />);

    expect(screen.getByRole('link', { name: /login/i })).toBeInTheDocument();
  });

  it('renders user menu when user is authenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'authenticated',
      user: {
        _id: 'test-user-id' as Id<'users'>,
        _creationTime: Date.now(),
        type: 'anonymous',
        name: 'Test User',
      },
      accessLevel: 'user',
      permissions: ['attendance:read', 'presentation:read'],
    });

    render(<Navigation />);

    expect(screen.getByTestId('user-menu')).toBeInTheDocument();
  });

  it('renders nothing when auth state is loading', () => {
    vi.mocked(useAuthState).mockReturnValue(undefined);

    render(<Navigation />);

    // Should not render login button or user menu
    expect(screen.queryByRole('link', { name: /login/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-menu')).not.toBeInTheDocument();
  });

  it('links brand to / while auth state is loading', () => {
    vi.mocked(useAuthState).mockReturnValue(undefined);

    render(<Navigation />);

    const brandLink = screen.getByRole('link', { name: /chatroom/i });
    expect(brandLink).toHaveAttribute('href', '/');
  });

  it('links brand to / when user is unauthenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'unauthenticated',
      reason: 'test',
    });

    render(<Navigation />);

    const brandLink = screen.getByRole('link', { name: /chatroom/i });
    expect(brandLink).toHaveAttribute('href', '/');
  });

  it('links brand to /app when user is authenticated', () => {
    vi.mocked(useAuthState).mockReturnValue({
      sessionId: 'test-session',
      state: 'authenticated',
      user: {
        _id: 'test-user-id' as Id<'users'>,
        _creationTime: Date.now(),
        type: 'anonymous',
        name: 'Test User',
      },
      accessLevel: 'user',
      permissions: ['attendance:read', 'presentation:read'],
    });

    render(<Navigation />);

    const brandLink = screen.getByRole('link', { name: /chatroom/i });
    expect(brandLink).toHaveAttribute('href', '/app');
  });
});
