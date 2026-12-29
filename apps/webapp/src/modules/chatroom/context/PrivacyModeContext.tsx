'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export interface PrivacyModeState {
  /** True while the open chatroom view masks its branch labels. */
  privacyModeActive: boolean;
  /** Flips privacy mode for the open chatroom view. */
  togglePrivacyMode: () => void;
}

/** The open chatroom view owns the toggle, so the context has no default value. */
const PrivacyModeContext = createContext<PrivacyModeState | null>(null);

/**
 * Owns the transient privacy mode for one open chatroom view: the header toggle
 * and every branch row read the same state. Privacy mode starts on for each
 * chatroom and returns on when the chatroom id changes, without remounting the
 * sidebar.
 */
export function PrivacyModeProvider({
  chatroomId,
  children,
}: {
  chatroomId: string;
  children: ReactNode;
}) {
  const [mode, setMode] = useState({ chatroomId, active: true });

  // Reset while rendering so the new chatroom view masks on its first paint.
  if (mode.chatroomId !== chatroomId) {
    setMode({ chatroomId, active: true });
  }
  const privacyModeActive = mode.chatroomId === chatroomId ? mode.active : true;

  const togglePrivacyMode = useCallback(() => {
    setMode((current) => ({
      chatroomId,
      active: current.chatroomId === chatroomId ? !current.active : false,
    }));
  }, [chatroomId]);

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

/** The mask input for branch labels. Outside a chatroom view privacy mode is off. */
export function usePrivacyModeActive(): boolean {
  return useContext(PrivacyModeContext)?.privacyModeActive ?? false;
}
