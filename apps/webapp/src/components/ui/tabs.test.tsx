import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

describe('Tabs', () => {
  it('applies orientation-aware layout classes on root', () => {
    const { container } = render(
      <Tabs defaultValue="tab1">
        <TabsList>
          <TabsTrigger value="tab1">Tab 1</TabsTrigger>
        </TabsList>
        <TabsContent value="tab1">Content</TabsContent>
      </Tabs>
    );
    const root = container.querySelector('[data-slot="tabs"]');
    expect(root).toHaveAttribute('data-orientation', 'horizontal');
    expect(root?.className).toContain('data-[orientation=horizontal]:flex-col');

    const tabsList = container.querySelector('[data-slot="tabs-list"]');
    expect(tabsList?.className).toContain('group-data-[orientation=horizontal]/tabs:h-9');
  });
});
