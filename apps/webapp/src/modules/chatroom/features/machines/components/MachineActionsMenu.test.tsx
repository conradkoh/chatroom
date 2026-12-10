import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { buildMachineActions, type MachineActionAvailability } from './machineActions';
import { MachineActionsMenu } from './MachineActionsMenu';

function renderMenu(availability?: MachineActionAvailability) {
  const onRename = vi.fn();
  const onExport = vi.fn();
  const onImport = vi.fn();
  const onDelete = vi.fn();
  render(
    <MachineActionsMenu
      actions={buildMachineActions({ onRename, onExport, onImport, onDelete }, availability)}
    />
  );
  return { onRename, onExport, onImport, onDelete };
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByTestId('machine-actions-trigger'));
  await screen.findAllByRole('menuitem');
  return user;
}

describe('MachineActionsMenu', () => {
  it('opens from the "Machine actions" trigger and lists rename, export, import then delete', async () => {
    renderMenu();
    await openMenu();

    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Rename',
      'Export chatrooms',
      'Import chatrooms…',
      'Delete machine…',
    ]);
    expect(items.every((item) => !(item as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByTestId('machine-action-export').textContent).toBe('Export chatrooms');
    expect(screen.getByTestId('machine-action-import').textContent).toBe('Import chatrooms…');
  });

  it('separates the destructive action from the safe ones', async () => {
    renderMenu();
    await openMenu();

    const menu = await screen.findByRole('menu');
    const children = Array.from(menu.children);
    const separatorIndex = children.findIndex(
      (child) => child.getAttribute('data-slot') === 'dropdown-menu-separator'
    );
    expect(separatorIndex).toBe(3);

    const destructive = screen.getByTestId('machine-action-delete');
    expect(destructive.className).toContain('text-chatroom-status-error');
    expect(screen.getByTestId('machine-action-rename').className).not.toContain(
      'text-chatroom-status-error'
    );
  });

  it('calls the rename handler from its item', async () => {
    const { onRename, onExport, onImport, onDelete } = renderMenu();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-rename'));

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onExport).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('calls the export handler from its item', async () => {
    const { onRename, onExport, onImport, onDelete } = renderMenu();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-export'));

    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onRename).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('calls the import handler from its item', async () => {
    const { onRename, onExport, onImport, onDelete } = renderMenu();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-import'));

    expect(onImport).toHaveBeenCalledTimes(1);
    expect(onRename).not.toHaveBeenCalled();
    expect(onExport).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('calls the delete handler from its item', async () => {
    const { onRename, onExport, onImport, onDelete } = renderMenu();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-delete'));

    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onRename).not.toHaveBeenCalled();
    expect(onExport).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it('renders no reason and no aria-disabled when the card passes no availability', async () => {
    renderMenu();
    await openMenu();

    expect(screen.queryAllByTestId(/^machine-action-reason-/).length).toBe(0);
    for (const item of screen.getAllByRole('menuitem')) {
      expect(item).not.toHaveAttribute('aria-disabled');
    }
  });

  it('keeps a disabled item in its slot with aria-disabled, the dimmed class and its reason', async () => {
    renderMenu({
      disabled: {
        export: 'Needs a machine daemon to read chatrooms',
        import: 'Needs a machine daemon to create chatrooms',
        delete: 'Delete it on the host: chatroom ephemeral machine delete',
      },
    });
    await openMenu();

    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Rename',
      'Export chatroomsNeeds a machine daemon to read chatrooms',
      'Import chatrooms…Needs a machine daemon to create chatrooms',
      'Delete machine…Delete it on the host: chatroom ephemeral machine delete',
    ]);

    const menu = await screen.findByRole('menu');
    const children = Array.from(menu.children);
    expect(
      children.findIndex((child) => child.getAttribute('data-slot') === 'dropdown-menu-separator')
    ).toBe(3);

    const exportItem = screen.getByTestId('machine-action-export');
    expect(exportItem).toHaveAttribute('aria-disabled', 'true');
    expect(exportItem).toHaveAttribute('data-disabled');
    expect(exportItem.className).toContain('text-chatroom-text-secondary');
    expect(exportItem.className).toContain('data-disabled:opacity-100');
    expect(exportItem.className).not.toContain('text-chatroom-status-error');

    const reason = screen.getByTestId('machine-action-reason-export');
    expect(reason.textContent).toBe('Needs a machine daemon to read chatrooms');
    expect(reason.className).toContain('text-chatroom-text-muted');
    expect(reason.className).toContain('text-[10px]');
    expect(reason.className).toContain('max-w-[15rem]');

    expect(screen.getByTestId('machine-action-reason-import').textContent).toBe(
      'Needs a machine daemon to create chatrooms'
    );
    expect(screen.getByTestId('machine-action-reason-delete').textContent).toBe(
      'Delete it on the host: chatroom ephemeral machine delete'
    );
  });

  it('keeps the enabled rename item activatable next to disabled items', async () => {
    const { onRename, onExport, onImport, onDelete } = renderMenu({
      disabled: { export: 'Needs a machine daemon to read chatrooms' },
    });
    const user = await openMenu();

    const rename = screen.getByTestId('machine-action-rename');
    expect(rename).not.toHaveAttribute('aria-disabled');
    expect(rename.className).toContain('text-chatroom-text-primary');

    await user.click(rename);

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onExport).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('runs no handler when a disabled item is clicked and keeps the menu open', async () => {
    const { onRename, onExport, onImport, onDelete } = renderMenu({
      disabled: {
        export: 'Needs a machine daemon to read chatrooms',
        import: 'Needs a machine daemon to create chatrooms',
        delete: 'Delete it on the host: chatroom ephemeral machine delete',
      },
    });
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-export'));
    await user.click(screen.getByTestId('machine-action-import'));
    await user.click(screen.getByTestId('machine-action-delete'));

    expect(onRename).not.toHaveBeenCalled();
    expect(onExport).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('reaches a disabled item with the arrow keys and keeps the menu open on Enter or Space', async () => {
    const { onExport } = renderMenu({
      disabled: { export: 'Needs a machine daemon to read chatrooms' },
    });
    const user = userEvent.setup();

    screen.getByTestId('machine-actions-trigger').focus();
    await user.keyboard('{Enter}');
    await screen.findAllByRole('menuitem');
    expect(screen.getByTestId('machine-action-rename')).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('machine-action-export')).toHaveFocus();

    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onExport).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('machine-action-import')).toHaveFocus();
  });
});
