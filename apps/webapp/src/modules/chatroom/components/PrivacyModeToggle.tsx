'use client';

import { Eye, EyeOff } from 'lucide-react';
import { memo } from 'react';

export interface PrivacyModeToggleProps {
  privacyModeActive: boolean;
  onToggle: () => void;
}

const headerIconButtonClassName =
  'bg-transparent text-chatroom-text-secondary w-8 h-8 flex items-center justify-center cursor-pointer transition-all duration-100 hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary outline-none focus:outline-none focus-visible:outline-none';

export const PrivacyModeToggle = memo(function PrivacyModeToggle({
  privacyModeActive,
  onToggle,
}: PrivacyModeToggleProps) {
  const label = privacyModeActive ? 'Turn off privacy mode' : 'Turn on privacy mode';
  return (
    <button
      type="button"
      className={headerIconButtonClassName}
      title={label}
      aria-label={label}
      aria-pressed={privacyModeActive}
      onClick={onToggle}
      data-testid="privacy-mode-toggle"
    >
      {privacyModeActive ? <EyeOff size={16} /> : <Eye size={16} />}
    </button>
  );
});
