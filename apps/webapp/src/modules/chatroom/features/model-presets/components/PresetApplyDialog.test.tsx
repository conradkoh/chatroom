import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as ConvexReact from 'convex/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PresetApplyDialog } from './PresetApplyDialog';
import type {
  AgentModelPresetSummary,
  AgentModelPresetPreviewResult,
  ApplyAgentModelPresetResult,
} from '../types/modelPresets';

const mocks = vi.hoisted(() => ({
  plan: undefined as unknown,
  apply: vi.fn(),
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => ['session-1'],
  useSessionMutation: () => mocks.apply,
}));

vi.mock('convex/react', async (importOriginal) => {
  const actual = await importOriginal<typeof ConvexReact>();
  return {
    ...actual,
    useQueries: (queries: { plan?: unknown }) => ({
      plan: queries.plan ? mocks.plan : undefined,
    }),
  };
});

vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    agentModelPresets: {
      getAgentModelPresetApplyPlan: 'agentModelPresets:getAgentModelPresetApplyPlan',
      applyAgentModelPreset: 'agentModelPresets:applyAgentModelPreset',
    },
  },
}));

const PRESET = { presetId: 'preset-deep', name: 'Deep work' } as AgentModelPresetSummary;
const TARGET = {
  chatroomId: 'room-1' as never,
  workspaceId: 'ws-1' as never,
};

const ENTRY = (role: string, model = 'claude-opus-4-8') => ({
  role,
  agentHarness: 'opencode-sdk',
  model,
});

const PLAN: AgentModelPresetPreviewResult = {
  activeTeam: { teamStructureId: 'duo@1', updatedAt: 7 },
  preset: { presetId: 'preset-deep', name: 'Deep work', updatedAt: 11 },
  workspace: { workspaceId: 'ws-1', workspaceLabel: 'host:/repo' },
  slots: [
    {
      role: 'coordinator',
      entry: ENTRY('coordinator'),
      previous: { agentHarness: 'pi-sdk', model: 'gpt-5.6' },
      kind: 'change',
    },
    { role: 'prime', entry: ENTRY('prime'), previous: null, kind: 'configure' },
    { role: 'refine', entry: ENTRY('refine'), previous: ENTRY('refine'), kind: 'unchanged' },
    {
      role: 'reviewer',
      entry: ENTRY('reviewer'),
      previous: null,
      kind: 'failed',
      reason: { code: 'model_unavailable', message: 'Model unavailable on this machine' },
    },
  ],
} as AgentModelPresetPreviewResult;

const COMPLETE: Extract<ApplyAgentModelPresetResult, { outcome: 'complete' }> = {
  outcome: 'complete',
  presetId: 'preset-deep',
  appliedCount: 2,
  slots: [
    { role: 'coordinator', outcome: 'requested' },
    { role: 'prime', outcome: 'saved' },
    { role: 'refine', outcome: 'unchanged' },
    { role: 'reviewer', outcome: 'failed' },
  ],
} as unknown as Extract<ApplyAgentModelPresetResult, { outcome: 'complete' }>;

function renderDialog(
  overrides: {
    plan?: unknown;
    onClose?: () => void;
    onApplied?: (name: string, slots: readonly unknown[]) => void;
  } = {}
) {
  mocks.plan =
    overrides.plan === 'loading' ? undefined : overrides.plan === undefined ? PLAN : overrides.plan;
  const onClose = overrides.onClose ?? vi.fn();
  const onApplied = overrides.onApplied ?? vi.fn();
  const finalFocusRef = { current: null };
  const view = render(
    <PresetApplyDialog
      preset={PRESET}
      target={TARGET}
      finalFocusRef={finalFocusRef}
      onClose={onClose}
      onApplied={onApplied as never}
    />
  );
  return { ...view, onClose, onApplied, finalFocusRef };
}

describe('PresetApplyDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apply.mockResolvedValue(COMPLETE);
  });

  it('names the preset and focuses Cancel first', async () => {
    renderDialog();

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Apply preset “Deep work”?')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('preset-apply-cancel')).toHaveFocus());
  });

  it('uses a fixed width and height in loaded and loading states', () => {
    const { unmount } = renderDialog();
    const loadedClass = screen.getByTestId('preset-apply-dialog').className;
    expect(loadedClass).toContain('sm:max-w-2xl');
    expect(loadedClass).toContain('h-[min(82dvh,36rem)]');
    expect(loadedClass).not.toContain('sm:max-w-md');
    unmount();

    renderDialog({ plan: 'loading' });
    const loadingClass = screen.getByTestId('preset-apply-dialog').className;
    expect(loadingClass).toContain('sm:max-w-2xl');
    expect(loadingClass).toContain('h-[min(82dvh,36rem)]');
    expect(loadingClass).not.toContain('sm:max-w-md');
  });

  it('shows the checking state while the plan reads', () => {
    renderDialog({ plan: 'loading' });

    expect(screen.getByRole('status')).toHaveTextContent('Checking agents...');
    expect(screen.getByTestId('preset-apply-confirm')).toBeDisabled();
  });

  it('renders a plan error verbatim and allows only Cancel', () => {
    renderDialog({ plan: new Error('Operation budget exceeded') });

    expect(screen.getByTestId('preset-apply-unavailable')).toHaveTextContent(
      'Operation budget exceeded'
    );
    expect(screen.getByTestId('preset-apply-confirm')).toBeDisabled();
    expect(screen.getByTestId('preset-apply-cancel')).toBeEnabled();
  });

  it('renders the plan unavailable reason verbatim', () => {
    renderDialog({
      plan: {
        ...PLAN,
        slots: [],
        unavailable: { code: 'inactive_workspace', message: 'The workspace is not active.' },
      },
    });

    expect(screen.getByTestId('preset-apply-unavailable')).toHaveTextContent(
      'The workspace is not active.'
    );
    expect(screen.getByTestId('preset-apply-confirm')).toBeDisabled();
  });

  it('renders every slot kind in an aligned table with status colours', () => {
    renderDialog();

    expect(
      screen.getByText(
        '1 agent will change, 1 agent will be configured, 1 is already the same and 1 role cannot be applied.'
      )
    ).toBeInTheDocument();

    const slots = screen.getByTestId('preset-apply-slots');
    const table = within(slots).getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent)
    ).toEqual(['Agent', 'Current', 'New', 'Status']);

    const rows = within(table).getAllByTestId('preset-apply-slot');
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(within(row).getAllByRole('cell')).toHaveLength(4);
    }

    const cellsOf = (row: HTMLElement) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);

    expect(rows[0]).toHaveAttribute('data-kind', 'change');
    expect(cellsOf(rows[0])).toEqual([
      'coordinator',
      'pi-sdk · gpt-5.6',
      'opencode-sdk · claude-opus-4-8',
      'Will change',
    ]);
    expect(within(rows[0]).getByText('Will change')).toHaveClass('text-chatroom-status-warning');

    expect(rows[1]).toHaveAttribute('data-kind', 'configure');
    expect(cellsOf(rows[1])).toEqual([
      'prime',
      '—',
      'opencode-sdk · claude-opus-4-8',
      'Will be configured',
    ]);
    expect(within(rows[1]).getByText('Will be configured')).toHaveClass(
      'text-chatroom-status-info'
    );

    expect(rows[2]).toHaveAttribute('data-kind', 'unchanged');
    expect(cellsOf(rows[2])).toEqual([
      'refine',
      'opencode-sdk · claude-opus-4-8',
      'opencode-sdk · claude-opus-4-8',
      'Already the same',
    ]);
    expect(within(rows[2]).getByText('Already the same')).toHaveClass('text-chatroom-text-muted');

    expect(rows[3]).toHaveAttribute('data-kind', 'failed');
    expect(cellsOf(rows[3])).toEqual([
      'reviewer',
      '—',
      'opencode-sdk · claude-opus-4-8',
      'Model unavailable on this machine',
    ]);
    expect(within(rows[3]).getByText('Model unavailable on this machine')).toHaveClass(
      'text-chatroom-status-error'
    );
  });

  it('sends the reviewed team token and preset revision, then reports the result', async () => {
    const { onApplied, onClose } = renderDialog();

    await userEvent.click(screen.getByTestId('preset-apply-confirm'));

    expect(mocks.apply).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      workspaceId: 'ws-1',
      presetId: 'preset-deep',
      expectedTeam: { teamStructureId: 'duo@1', updatedAt: 7 },
      expectedPresetUpdatedAt: 11,
    });
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith('Deep work', COMPLETE.slots));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the stale body and a Recheck action on a stale outcome', async () => {
    mocks.apply.mockResolvedValue({ outcome: 'stale_preset' });
    const { onApplied } = renderDialog();

    await userEvent.click(screen.getByTestId('preset-apply-confirm'));

    expect(await screen.findByTestId('preset-apply-stale')).toHaveTextContent(
      'The team or preset changed while you were reviewing. Nothing was applied.'
    );
    expect(screen.getByTestId('preset-apply-recheck')).toBeEnabled();
    expect(onApplied).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('preset-apply-recheck'));

    expect(screen.queryByTestId('preset-apply-stale')).toBeNull();
    expect(screen.getByTestId('preset-apply-confirm')).toBeEnabled();
  });

  it('shows the failure body and a Retry action after a throw', async () => {
    mocks.apply.mockRejectedValue(new Error('transport'));
    renderDialog();

    await userEvent.click(screen.getByTestId('preset-apply-confirm'));

    expect(await screen.findByTestId('preset-apply-error')).toHaveTextContent(
      'Could not apply the preset.'
    );
    expect(screen.getByTestId('preset-apply-retry')).toBeEnabled();
  });

  it('renders an unavailable apply reason verbatim', async () => {
    mocks.apply.mockResolvedValue({
      outcome: 'unavailable',
      reason: { code: 'inactive_workspace', message: 'The workspace is not active.' },
    });
    renderDialog();

    await userEvent.click(screen.getByTestId('preset-apply-confirm'));

    expect(await screen.findByTestId('preset-apply-error')).toHaveTextContent(
      'The workspace is not active.'
    );
  });

  it('blocks a second apply while one is in flight', async () => {
    let resolve!: (result: ApplyAgentModelPresetResult) => void;
    mocks.apply.mockImplementation(
      () =>
        new Promise<ApplyAgentModelPresetResult>((done) => {
          resolve = done;
        })
    );
    renderDialog();

    await userEvent.click(screen.getByTestId('preset-apply-confirm'));

    expect(screen.getByTestId('preset-apply-confirm')).toBeDisabled();
    expect(screen.getByTestId('preset-apply-confirm')).toHaveTextContent('Applying...');
    expect(screen.getByTestId('preset-apply-cancel')).toBeDisabled();

    resolve(COMPLETE);
  });
});
