import { render, screen } from '@testing-library/react';
import { List } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { SidebarSection } from './SidebarSection';

describe('SidebarSection', () => {
  it('renders the section header at the section-header size with a 14px icon', () => {
    const { container } = render(
      <SidebarSection.Root title="Pending Review" count={2} icon={List}>
        <div />
      </SidebarSection.Root>
    );

    const header = screen.getByText('Pending Review (2)').parentElement?.parentElement;
    expect(header).toHaveClass('text-sm');
    expect(header).not.toHaveClass('text-label');
    expect(header).not.toHaveClass('text-[10px]');
    expect(container.querySelector('svg')).toHaveAttribute('width', '14');
  });
});
