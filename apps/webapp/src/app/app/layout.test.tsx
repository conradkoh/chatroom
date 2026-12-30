import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AppLayout from './layout';

import {
  usePrivacyMode,
  usePrivacyModeActive,
} from '@/modules/chatroom/context/PrivacyModeContext';

vi.mock('@/components/ui/spinner', () => ({ PageSpinner: () => null }));
vi.mock('@/modules/auth/AuthErrorBoundary', () => ({
  AuthErrorBoundary: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/modules/auth/RequireLogin', () => ({
  RequireLogin: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/modules/chatroom/components/ChatroomSwitcher', () => ({ ChatroomSwitcher: () => null }));
vi.mock('@/modules/chatroom/components/GlobalNotificationListener', () => ({
  GlobalNotificationListener: () => null,
}));
vi.mock('@/modules/chatroom/context/ChatroomListingContext', () => ({
  ChatroomListingProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('@/modules/chatroom/context/CommandDialogContext', () => ({
  CommandDialogProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

function PrivacyModeProbe() {
  const privacyModeActive = usePrivacyModeActive();
  const { togglePrivacyMode } = usePrivacyMode();
  return (
    <button
      type="button"
      data-testid="privacy-mode-probe"
      data-active={String(privacyModeActive)}
      onClick={togglePrivacyMode}
    >
      Toggle privacy
    </button>
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe('AppLayout privacy mode provider', () => {
  it('provides one privacy mode preference to every /app surface', () => {
    render(
      <AppLayout>
        <PrivacyModeProbe />
      </AppLayout>
    );

    const probe = screen.getByTestId('privacy-mode-probe');
    expect(probe).toHaveAttribute('data-active', 'true');

    fireEvent.click(probe);
    expect(probe).toHaveAttribute('data-active', 'false');
    expect(localStorage.getItem('chatroom:privacy-mode')).toBe('false');
  });
});
