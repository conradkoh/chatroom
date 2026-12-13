'use client';

import { memo } from 'react';

import type { HandoffSeverity } from '../../utils/handoffSeverity';
import { getSeverityChipClassNames, getSeverityLabel } from '../../utils/handoffSeverity';

import { cn } from '@/lib/utils';

export const SeverityChip = memo(function SeverityChip({
  severity,
  className,
}: {
  severity: HandoffSeverity;
  className?: string;
}) {
  return (
    <span
      className={cn(getSeverityChipClassNames(severity), className)}
      data-testid={`severity-chip-${severity}`}
    >
      {getSeverityLabel(severity)}
    </span>
  );
});
