import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SeverityChip } from './SeverityChip';
import { getSeverityChipClassNames } from '../../utils/handoffSeverity';

describe('SeverityChip', () => {
  it('renders the lowercase severity label with the shared chip classes', () => {
    render(<SeverityChip severity="high" />);

    const chip = screen.getByTestId('severity-chip-high');
    expect(chip).toHaveTextContent('high');
    expect(chip).toHaveClass(...getSeverityChipClassNames('high').split(' '));
  });

  it('appends a caller class without dropping the shared chip classes', () => {
    render(<SeverityChip severity="low" className="mt-0.5" />);

    const chip = screen.getByTestId('severity-chip-low');
    expect(chip).toHaveClass('mt-0.5', 'shrink-0', 'rounded-none', 'mr-1');
    expect(chip).toHaveTextContent('low');
  });
});
