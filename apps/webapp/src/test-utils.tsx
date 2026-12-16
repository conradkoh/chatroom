import { type RenderOptions, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { expect } from 'vitest';

/**
 * Custom render function that can be extended with providers, mocks, etc.
 * This is useful for wrapping components with context providers or other setup.
 *
 * @example
 * ```tsx
 * import { renderWithProviders } from '@/test-utils';
 *
 * test('my component', () => {
 *   renderWithProviders(<MyComponent />);
 * });
 * ```
 */
export function renderWithProviders(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  return render(ui, {
    ...options,
  });
}

/**
 * Render function that returns a userEvent instance for interacting with the component.
 *
 * @example
 * ```tsx
 * import { renderWithUser } from '@/test-utils';
 *
 * test('my component', async () => {
 *   const { user, getByLabelText } = renderWithUser(<MyComponent />);
 *   const input = getByLabelText('Name');
 *   await user.type(input, 'Alice');
 * });
 * ```
 */
export function renderWithUser(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  return {
    user: userEvent.setup(),
    ...render(ui, { ...options }),
  };
}

// Re-export everything from React Testing Library
export * from '@testing-library/react';
export { userEvent };

/**
 * Build the element geometry that a test stubs into `getBoundingClientRect`.
 *
 * @example
 * ```ts
 * vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(domRect(16, 320, 200, 28));
 * ```
 */
export function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return new DOMRect(left, top, width, height);
}

/**
 * Read the style of the Base UI positioner that holds the open context menu. The
 * positioner carries the anchor CSS variables, so a test observes the anchor that
 * positions the popup.
 */
export function contextMenuPositionerStyle(): string {
  const popup = document.querySelector('[data-slot="context-menu-content"]');
  if (!popup?.parentElement) throw new Error('The context menu is closed.');
  return popup.parentElement.getAttribute('style') ?? '';
}

export async function waitForOpenContent(testIdOrSelector: string, isSelector = false) {
  await waitFor(() => {
    const el = isSelector
      ? document.querySelector(testIdOrSelector)
      : document.querySelector(`[data-slot="${testIdOrSelector}"]`);
    expect(el).toBeInTheDocument();
  });
}
