import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FunctionReference } from 'convex/server';
import { getFunctionName } from 'convex/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MachineList } from './MachineList';
import type { UserMachine } from '../../../types/machine';
import type { MachineRowModel } from '../hooks/useMachineRows';

const mocks = vi.hoisted(() => ({
  setMachineAlias: vi.fn(),
}));

/**
 * Strict mock: any per-machine query throws. The ephemeral card must render from the
 * registry row alone, so a subscription here fails the test instead of returning data.
 */
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionQuery: (query: unknown) => {
    const name = getFunctionName(query as FunctionReference<'query'>);
    throw new Error(`Unexpected query: ${name}`);
  },
  useSessionMutation: (mutation: unknown) => {
    const name = getFunctionName(mutation as FunctionReference<'mutation'>);
    if (name === 'machines:setMachineAlias') return mocks.setMachineAlias;
    throw new Error(`Unexpected mutation: ${name}`);
  },
  useSessionPaginatedQuery: () => undefined,
}));

vi.mock('convex/react', () => ({
  useConvex: () => ({
    query: async () => {
      throw new Error('Unexpected convex.query');
    },
  }),
}));

const CREATED_AT = Date.UTC(2026, 10, 3, 12);
const MACHINE_ID = 'a1b2c3d4e5f6';
const IMAGE = 'chatroom-ephemeral:1.166.0';

function buildRow(
  machineOverrides: Partial<UserMachine> = {},
  rowOverrides: Partial<MachineRowModel> = {}
): MachineRowModel {
  const machine: UserMachine = {
    machineId: MACHINE_ID,
    hostname: 'studio-mac',
    os: 'linux',
    registeredAt: CREATED_AT,
    type: 'ephemeral',
    fleet: {
      state: 'running',
      image: IMAGE,
      createdAt: CREATED_AT,
      syncedAt: Date.now() - 5 * 60_000,
    },
    ...machineOverrides,
  };
  return {
    machine,
    displayName: machine.alias || machine.hostname,
    connected: undefined,
    lastSeenAt: undefined,
    usage: undefined,
    isEphemeral: true,
    ...rowOverrides,
  };
}

function renderCard(row: MachineRowModel = buildRow()) {
  return render(<MachineList rows={[row]} expandedMachineId={null} onToggle={() => {}} />);
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(screen.getByTestId('machine-actions-trigger'));
  await screen.findAllByRole('menuitem');
  return user;
}

describe('EphemeralMachineCard', () => {
  beforeEach(() => {
    mocks.setMachineAlias.mockReset();
    mocks.setMachineAlias.mockResolvedValue({ success: true });
  });

  it('renders one type label in its own box model and no status dot', () => {
    renderCard();

    const label = screen.getByTestId('machine-type-label');
    expect(label.textContent).toBe('Ephemeral');
    expect(label.className).toContain('uppercase');
    expect(label.className).toContain('font-mono');
    expect(label.className).toContain('border-chatroom-border');
    expect(label.className).toContain('text-chatroom-text-secondary');

    expect(screen.queryByTestId('machine-status-dot')).toBeNull();
    const card = screen.getByTestId('machine-card');
    expect(card.getAttribute('data-machine-type')).toBe('ephemeral');
    expect(card.getAttribute('data-machine-id')).toBe(MACHINE_ID);
  });

  it('shows Running in the success colour', () => {
    renderCard();

    const status = screen.getByTestId('machine-status');
    expect(status.textContent).toBe('Running');
    expect(status.className).toContain('text-chatroom-status-success');
  });

  it('shows Stopped without a failure colour and without daemon wording', () => {
    renderCard(buildRow({ fleet: { ...buildRow().machine.fleet!, state: 'stopped' } }));

    const status = screen.getByTestId('machine-status');
    expect(status.textContent).toBe('Stopped');
    expect(status.className).not.toContain('text-chatroom-status-success');
    expect(status.className).not.toContain('text-chatroom-status-error');
    expect(status.className).not.toContain('text-chatroom-status-warning');
    expect(screen.getByTestId('machine-card').textContent).not.toMatch(/Online|Offline|Checking/);
  });

  it('renders the sync line beside the meta line, with no border and no dot', () => {
    renderCard();

    const sync = screen.getByTestId('machine-sync-line');
    expect(sync.textContent).toBe('Synced 5 minutes ago');
    expect(screen.getAllByTestId('machine-sync-line')).toHaveLength(1);
    expect(
      within(screen.getByTestId('machine-meta')).queryByTestId('machine-sync-line')
    ).toBeNull();
    expect(sync.className).not.toContain('border');
    expect(sync.className).not.toContain('bg-');
  });

  it('shows the id, the image and a created date instead of a registered date', () => {
    renderCard();

    expect(screen.getByTestId('machine-id').textContent).toBe(MACHINE_ID);
    expect(screen.getByTestId('machine-id').className).toContain('font-mono');
    expect(screen.getByTestId('machine-image').textContent).toBe(IMAGE);
    expect(screen.getByTestId('machine-created').textContent).toBe('Created Nov 3, 2026');
    expect(screen.getByTestId('machine-card').textContent).not.toContain('Registered');
  });

  it('renders no daemon-only surface and no expander', () => {
    renderCard();

    for (const testId of [
      'machine-expander',
      'machine-card-body',
      'machine-harness-chip',
      'machine-harness-chips',
      'machine-usage',
      'machine-usage-inline',
      'machine-roots-section',
      'machine-repositories-section',
      'machine-backups-section',
    ]) {
      expect(screen.queryByTestId(testId), testId).toBeNull();
    }
  });

  it('keeps the four actions in order and disables the three that need a daemon', async () => {
    renderCard();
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

    expect(screen.getByTestId('machine-action-rename')).not.toHaveAttribute('aria-disabled');

    for (const [id, reason] of [
      ['export', 'Needs a machine daemon to read chatrooms'],
      ['import', 'Needs a machine daemon to create chatrooms'],
      ['delete', 'Delete it on the host: chatroom ephemeral machine delete'],
    ] as const) {
      const item = screen.getByTestId(`machine-action-${id}`);
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByTestId(`machine-action-reason-${id}`).textContent).toBe(reason);
    }
  });

  it('opens no dialog when a disabled action is clicked and keeps the menu open', async () => {
    renderCard();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-export'));
    await user.click(screen.getByTestId('machine-action-import'));
    await user.click(screen.getByTestId('machine-action-delete'));

    expect(screen.queryByTestId('delete-machine-dialog')).toBeNull();
    expect(screen.queryByTestId('import-dialog')).toBeNull();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('renames from the menu with Enter and saves the typed alias', async () => {
    renderCard();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-rename'));
    const input = await screen.findByTestId('machine-alias-input');
    expect(input).toHaveFocus();

    await user.clear(input);
    await user.type(input, 'Studio Mac');
    await user.keyboard('{Enter}');

    expect(mocks.setMachineAlias).toHaveBeenCalledWith({
      machineId: MACHINE_ID,
      alias: 'Studio Mac',
    });
    expect(screen.queryByTestId('machine-alias-input')).toBeNull();
  });

  it('returns focus to the pencil when the rename is cancelled with Escape', async () => {
    renderCard();
    const user = await openMenu();

    await user.click(screen.getByTestId('machine-action-rename'));
    const input = await screen.findByTestId('machine-alias-input');
    await user.type(input, 'Discarded');
    await user.keyboard('{Escape}');

    expect(mocks.setMachineAlias).not.toHaveBeenCalled();
    expect(screen.queryByTestId('machine-alias-input')).toBeNull();
    expect(screen.getByTestId('machine-alias-edit')).toHaveFocus();
  });

  it('falls back to the hostname and shows the alias when one is set', () => {
    const { unmount } = renderCard();
    expect(screen.getByTestId('machine-name').textContent).toBe('studio-mac');
    unmount();

    renderCard(buildRow({ alias: 'Studio Fleet' }));
    expect(screen.getByTestId('machine-name').textContent).toBe('Studio Fleet');
  });

  it('renders no status or sync line when the row carries no fleet projection', () => {
    renderCard(buildRow({ fleet: undefined }));

    expect(screen.queryByTestId('machine-status')).toBeNull();
    expect(screen.queryByTestId('machine-sync-line')).toBeNull();
  });
});
