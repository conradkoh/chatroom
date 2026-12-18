import { render, screen } from '@testing-library/react';
import { List } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { SidebarSection } from './SidebarSection';

describe('SidebarSection.Header', () => {
  it('renders the section header at the section-header size with a 14px icon', () => {
    const { container } = render(
      <SidebarSection.Header title="Pending Review" count={2} icon={List} />
    );

    const header = container.firstElementChild;
    expect(screen.getByText('Pending Review (2)')).toBeInTheDocument();
    expect(header).toHaveClass('text-sm', 'text-chatroom-text-muted');
    expect(header).not.toHaveClass('text-label');
    expect(header).not.toHaveClass('text-[10px]');
    expect(container.querySelector('svg')).toHaveAttribute('width', '14');
    expect(container.querySelector('svg')).toHaveAttribute('height', '14');
  });
});
