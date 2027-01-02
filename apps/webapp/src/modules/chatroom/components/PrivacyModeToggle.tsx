'use client';

import { Eye, EyeOff } from 'lucide-react';
import { memo } from 'react';

import { headerIconButtonClassName } from '@/components/ui/headerIconButtonStyles';

export interface PrivacyModeToggleProps {
  privacyModeActive: boolean;
  onToggle: () => void;
}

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
