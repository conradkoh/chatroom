'use client';

import { usePersistedState } from '../usePersistedState';

const STORAGE_KEY = 'chatroom:privacy-mode';

const isValidBoolean = (v: unknown): v is boolean => typeof v === 'boolean';

/**
 * Persisted privacy mode preference for the chatroom view.
 *
 * One key holds the value for every chatroom, so the preference survives
 * reloads and chatroom switches. Defaults to `true` when nothing is stored,
 * and an invalid stored value falls back to the default.
 */
export function usePrivacyModePreference(): [boolean, (active: boolean) => void] {
  return usePersistedState<boolean>(STORAGE_KEY, true, { validate: isValidBoolean });
}
