// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DimensionSelect } from './DimensionSelect';

afterEach(() => {
  cleanup();
});

function openTrigger(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

describe('DimensionSelect', () => {
  it('shows the active value in the trigger and pins it with a hint when the window omits it', async () => {
    render(
      <DimensionSelect
        label="Role"
        options={['new-role', 'prime']}
        value="old-role"
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus="ready"
      />
    );
    const trigger = screen.getByRole('button', { name: 'Role' });
    expect(trigger.textContent).toBe('old-role');
    expect(trigger.querySelector('[title="old-role"]')).toBeTruthy();

    openTrigger('Role');
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'All roles',
      'old-role · no logs in this time range',
      'new-role',
      'prime',
    ]);
    expect(options[1]?.getAttribute('aria-selected')).toBe('true');
    expect(options[2]?.getAttribute('aria-selected')).toBe('false');
    expect((options[1] as HTMLElement).querySelector('svg')).toBeTruthy();
  });

  it('lists window choices in server order when the active value is present', async () => {
    render(
      <DimensionSelect
        label="Role"
        options={['new-role', 'prime']}
        value="prime"
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus="ready"
      />
    );

    openTrigger('Role');
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'All roles',
      'new-role',
      'prime',
    ]);
    expect(options[2]?.getAttribute('aria-selected')).toBe('true');
  });

  it.each(['pending', 'failed'] as const)(
    'pins the active value without a hint while choices are %s',
    async (status) => {
      render(
        <DimensionSelect
          label="Role"
          options={['new-role']}
          value="old-role"
          onChange={vi.fn()}
          allLabel="All roles"
          choicesStatus={status}
        />
      );

      openTrigger('Role');
      const options = await screen.findAllByRole('option');
      expect(options.map((option) => option.textContent)).toEqual([
        'All roles',
        'old-role',
        'new-role',
      ]);
      expect(screen.queryByText('no logs in this time range')).toBeNull();
    }
  );

  it.each([
    ['idle', 'Select a chatroom first'],
    ['pending', 'Loading choices…'],
    ['ready', 'No roles in this time range'],
    ['failed', 'Filter choices did not refresh'],
  ] as const)('shows the %s empty line when the window has no choices', async (status, text) => {
    render(
      <DimensionSelect
        label="Role"
        options={[]}
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus={status}
      />
    );

    openTrigger('Role');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All roles',
    ]);
  });

  it('lists harness choices with All harnesses and the harness search placeholder', async () => {
    render(
      <DimensionSelect
        label="Harness"
        options={['opencode']}
        onChange={vi.fn()}
        allLabel="All harnesses"
        choicesStatus="ready"
      />
    );

    const trigger = screen.getByRole('button', { name: 'Harness' });
    expect(trigger.querySelector('[title="All harnesses"]')).toBeTruthy();
    openTrigger('Harness');
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['All harnesses', 'opencode']);
    expect(await screen.findByPlaceholderText('Search harness…')).toBeTruthy();
  });

  it('uses the harness empty line when the window has no harnesses', async () => {
    render(
      <DimensionSelect
        label="Harness"
        options={[]}
        onChange={vi.fn()}
        allLabel="All harnesses"
        choicesStatus="ready"
      />
    );

    openTrigger('Harness');
    expect(await screen.findByText('No harnesses in this time range')).toBeTruthy();
  });

  it('filters rows by the search term and shows No results on a miss', async () => {
    render(
      <DimensionSelect
        label="Role"
        options={['alpha', 'beta']}
        value="beta"
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus="ready"
      />
    );

    openTrigger('Role');
    const search = await screen.findByPlaceholderText('Search role…');
    fireEvent.change(search, { target: { value: 'alp' } });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All roles',
      'alpha',
    ]);

    fireEvent.change(search, { target: { value: 'missing' } });
    expect(screen.getByText('No results')).toBeTruthy();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All roles',
    ]);
  });

  it('calls onChange(undefined) when All roles is selected', async () => {
    const onChange = vi.fn();
    render(
      <DimensionSelect
        label="Role"
        options={['prime']}
        value="prime"
        onChange={onChange}
        allLabel="All roles"
        choicesStatus="ready"
      />
    );

    openTrigger('Role');
    fireEvent.click(await screen.findByRole('option', { name: 'All roles' }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('keeps the trigger text and enabled state independent of choicesStatus', () => {
    const { rerender } = render(
      <DimensionSelect
        label="Role"
        options={['new-role']}
        value="old-role"
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus="pending"
      />
    );
    const pendingTrigger = screen.getByRole('button', { name: 'Role' }) as HTMLButtonElement;
    expect(pendingTrigger.textContent).toBe('old-role');
    expect(pendingTrigger.disabled).toBe(false);

    rerender(
      <DimensionSelect
        label="Role"
        options={['new-role']}
        value="old-role"
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus="failed"
      />
    );
    const failedTrigger = screen.getByRole('button', { name: 'Role' }) as HTMLButtonElement;
    expect(failedTrigger.textContent).toBe('old-role');
    expect(failedTrigger.disabled).toBe(false);
  });

  it('uses the wide popover and limits the list body height', async () => {
    render(
      <DimensionSelect
        label="Role"
        options={['prime']}
        onChange={vi.fn()}
        allLabel="All roles"
        choicesStatus="ready"
      />
    );

    openTrigger('Role');
    await screen.findByPlaceholderText('Search role…');
    expect(document.querySelector('.w-72')).toBeTruthy();
    expect(document.querySelector('.w-64')).toBeNull();
    expect(document.querySelector('[data-picker-scroll-body]')?.className).toContain('max-h-60');
  });
});
