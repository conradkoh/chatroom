'use client';

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';

import { usePrivacyModePreference } from '../hooks/persistence/usePrivacyModePreference';

export interface PrivacyModeState {
  /** True while the open chatroom view masks its sensitive bottom bar branch. */
  privacyModeActive: boolean;
  /** Flips privacy mode for the open chatroom view. */
  togglePrivacyMode: () => void;
}

/** The open chatroom view owns the toggle, so the context has no default value. */
const PrivacyModeContext = createContext<PrivacyModeState | null>(null);

/**
 * Owns the privacy mode for the open chatroom view: the header toggle and the
 * open chatroom bottom bar read the same state. The preference persists in
 * localStorage, so it survives reloads and chatroom switches. It starts on when
 * nothing is stored.
 */
export function PrivacyModeProvider({ children }: { children: ReactNode }) {
  const [privacyModeActive, setPrivacyModeActive] = usePrivacyModePreference();

  const togglePrivacyMode = useCallback(() => {
    setPrivacyModeActive(!privacyModeActive);
  }, [privacyModeActive, setPrivacyModeActive]);

  const value = useMemo(
    () => ({ privacyModeActive, togglePrivacyMode }),
    [privacyModeActive, togglePrivacyMode]
  );

  return <PrivacyModeContext.Provider value={value}>{children}</PrivacyModeContext.Provider>;
}

/** The one privacy-mode read for the open chatroom view. */
export function usePrivacyMode(): PrivacyModeState {
  const context = useContext(PrivacyModeContext);
  if (context === null) {
    throw new Error('usePrivacyMode must be used within PrivacyModeProvider');
  }
  return context;
}
