// fallow-ignore-file unused-file
/**
 * Shared privacy-mode test probe. A test mounts it inside a provider, clicks it
 * to toggle privacy mode, and reads `aria-pressed` to see the current value.
 */
import { usePrivacyMode } from '@/modules/chatroom/context/PrivacyModeContext';

export const PRIVACY_MODE_TOGGLE_TEST_ID = 'privacy-mode-toggle-probe';

export function PrivacyModeToggleProbe() {
  const { privacyModeActive, togglePrivacyMode } = usePrivacyMode();
  return (
    <button
      type="button"
      data-testid={PRIVACY_MODE_TOGGLE_TEST_ID}
      aria-pressed={privacyModeActive}
      onClick={togglePrivacyMode}
    >
      Toggle privacy mode
    </button>
  );
}
