'use client';

import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';

import { usePrivacyModePreference } from '../hooks/persistence/usePrivacyModePreference';

export interface PrivacyModeState {
  /** True while privacy mode masks sensitive branch labels on every surface. */
  privacyModeActive: boolean;
  /** Flips privacy mode for the whole `/app` tree. */
  togglePrivacyMode: () => void;
}

/** The `/app` layout owns the toggle, so the context has no default value. */
const PrivacyModeContext = createContext<PrivacyModeState | null>(null);

/**
 * Owns the privacy mode for the whole `/app` tree: the header toggle, every
 * branch-name surface and the handoff notification title read the same state.
 * The preference persists in localStorage, so it survives reloads and chatroom
 * switches. It starts on when nothing is stored.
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

/** The privacy-mode read that also exposes the toggle. Requires the provider. */
export function usePrivacyMode(): PrivacyModeState {
  const context = useContext(PrivacyModeContext);
  if (context === null) {
    throw new Error('usePrivacyMode must be used within PrivacyModeProvider');
  }
  return context;
}

/**
 * The one non-throwing privacy-mode read for surfaces that may render outside
 * the provider. A missing provider reads as privacy mode off, so the branch
 * labels fail open.
 */
export function usePrivacyModeActive(): boolean {
  return useContext(PrivacyModeContext)?.privacyModeActive ?? false;
}
