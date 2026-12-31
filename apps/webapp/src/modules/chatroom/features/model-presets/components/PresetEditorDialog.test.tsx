import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { PresetEditorDialog } from './PresetEditorDialog';
import type { HarnessOption } from '../../../direct-harness/hooks/useHarnessConfig';
import type {
  AgentModelPresetLimitValues,
  AgentModelPresetSummary,
  PresetEditorEntry,
  PresetEditorSeedRow,
  WriteAgentModelPresetResult,
} from '../types/modelPresets';

vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => true,
}));

vi.mock('@/hooks/useMobileKeyboard', () => ({
  useVisualViewportKeyboardInset: () => 0,
  useVisualViewportOffsetTop: () => 0,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => null,
  useSessionMutation: () => vi.fn(),
}));

// jsdom has no matchMedia. The nested pickers read it for the desktop split.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const LIMITS: AgentModelPresetLimitValues = { nameMaxLength: 40, presetLimit: 20 };

const DEEP = { presetId: 'preset-deep', name: 'Deep' } as AgentModelPresetSummary;
const FAST = { presetId: 'preset-fast', name: 'Fast' } as AgentModelPresetSummary;

const HARNESSES: HarnessOption[] = [
  { name: 'pi-sdk', displayName: 'Pi (SDK)', agents: [], providers: [] },
  { name: 'cursor-sdk', displayName: 'Cursor (SDK)', agents: [], providers: [] },
];

const MODELS: Readonly<Record<string, readonly string[]>> = {
  'pi-sdk': ['provider/model-a', 'provider/model-b'],
  'cursor-sdk': ['cursor/model-c'],
};

const GATEWAY_MODEL = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';

const remote = (
  role: string,
  agentHarness = 'pi-sdk',
  model = 'provider/model-a',
  optional = false
) => ({
  role,
  agentType: 'remote' as const,
  agentHarness,
  model,
  optional,
});

const COMPLETE_SEEDS: PresetEditorSeedRow[] = [
  remote('coordinator'),
  remote('prime'),
  { role: 'billing-specialist', agentType: 'custom', agentHarness: '', model: '', optional: false },
];

const EMPTY_PAIR_SEEDS: PresetEditorSeedRow[] = [
  remote('coordinator', '', ''),
  remote('prime', '', ''),
  { role: 'billing-specialist', agentType: 'custom', agentHarness: '', model: '', optional: false },
];

type SubmitFn = (
  name: string,
  entries: readonly PresetEditorEntry[]
) => Promise<WriteAgentModelPresetResult>;

const savedResult = () =>
  ({ outcome: 'saved', presetId: 'preset-new', name: 'Deep work', replaced: false }) as never;

async function renderEditor(
  overrides: {
    mode?: 'create' | 'edit';
    seeds?: readonly PresetEditorSeedRow[] | undefined;
    modelsByHarness?: Readonly<Record<string, readonly string[]>>;
    loadError?: string | null;
    presets?: readonly AgentModelPresetSummary[];
    editingPresetId?: string | null;
    onSubmit?: SubmitFn;
    onClose?: () => void;
  } = {}
) {
  const finalFocusRef = { current: null };
  const onSubmit: SubmitFn = overrides.onSubmit ?? (async () => savedResult());
  const onClose = overrides.onClose ?? vi.fn();
  const view = render(
    <PresetEditorDialog
      open
      mode={overrides.mode ?? 'create'}
      seeds={'seeds' in overrides ? overrides.seeds : COMPLETE_SEEDS}
      loadError={overrides.loadError ?? null}
      machineId="machine-1"
      harnesses={HARNESSES}
      modelsByHarness={overrides.modelsByHarness ?? MODELS}
      modelsLoading={false}
      limits={LIMITS}
      presets={overrides.presets ?? [DEEP, FAST]}
      editingPresetId={overrides.editingPresetId ?? null}
      finalFocusRef={finalFocusRef}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
  await waitFor(() => expect(nameInput()).toHaveFocus());
  return { ...view, onSubmit, onClose, finalFocusRef };
}

const nameInput = () => screen.getByTestId('preset-name-input') as HTMLInputElement;
const searchInput = () => screen.getByTestId('preset-editor-agent-search') as HTMLInputElement;
const submitBtn = () => screen.getByTestId('preset-save-submit');
const applyBtn = () => screen.getByTestId('preset-editor-apply-team');
const row = (role: string) => screen.getByTestId(`preset-editor-row-${role}`);
const broad = () => screen.getByTestId('preset-editor-broad');

async function pickHarness(container: HTMLElement, label: string) {
  await userEvent.click(within(container).getByTitle('Select harness'));
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(label) }));
}

async function pickModel(container: HTMLElement, labelPattern: RegExp) {
  await userEvent.click(within(container).getByTitle(/^Select model/));
  const option = await screen.findByRole('option', { name: labelPattern });
  await userEvent.click(option);
}

describe('PresetEditorDialog', () => {
  it('seeds create rows with the given pairs and titles the dialog Create preset', async () => {
    await renderEditor();

    expect(screen.getByRole('heading', { name: 'Create preset' })).toBeInTheDocument();
    expect(nameInput()).toHaveValue('');
    expect(submitBtn()).toBeDisabled();
    expect(within(row('coordinator')).getByTitle('Select harness')).toHaveTextContent('Pi (SDK)');
    expect(
      within(row('coordinator')).getByTitle('Select model: Provider / Model A')
    ).toHaveTextContent(/Model A/);
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('sm:max-w-4xl');
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('h-[min(82dvh,40rem)]');
    expect(screen.getByTestId('preset-editor-dialog').className).not.toContain('sm:max-w-2xl');
  });

  it('stacks harness and model on separate full-width lines in each remote row', async () => {
    await renderEditor();

    for (const role of ['coordinator', 'prime']) {
      const remoteRow = row(role);
      expect(remoteRow).toHaveClass('flex', 'flex-col', 'gap-2');
      expect(remoteRow.className).not.toContain('sm:grid');
      expect(remoteRow.firstElementChild).toHaveTextContent(role);

      const harnessSlot = within(remoteRow).getByTestId('preset-editor-row-harness');
      const modelSlot = within(remoteRow).getByTestId('preset-editor-row-model');
      expect(harnessSlot).toHaveClass('min-w-0', 'w-full');
      expect(modelSlot).toHaveClass('min-w-0', 'w-full');
      expect(
        harnessSlot.compareDocumentPosition(modelSlot) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(within(harnessSlot).getByTitle('Select harness')).toBeInTheDocument();
      expect(within(modelSlot).getByTitle('Select model: Provider / Model A')).toBeInTheDocument();
    }

    expect(within(row('billing-specialist')).queryByTestId('preset-editor-row-harness')).toBeNull();
    expect(within(row('billing-specialist')).queryByTestId('preset-editor-row-model')).toBeNull();
  });

  it('stacks the broad harness above the broad model without squeezing it by Apply', async () => {
    await renderEditor();
    // Pick a harness first so the model line shows a real model picker,
    // not the empty "No models available yet" button.
    await pickHarness(broad(), 'Pi \\(SDK\\)');

    const broadHarness = within(broad()).getByTestId('preset-editor-broad-harness');
    const broadModel = within(broad()).getByTestId('preset-editor-broad-model');
    const broadStack = broadHarness.parentElement;
    const modelLine = broadModel.parentElement;
    expect(broadHarness).toHaveClass('min-w-0', 'w-full');
    expect(broadStack).toHaveClass('flex', 'flex-col', 'gap-2');
    expect(broadStack?.className).not.toContain('sm:flex-row');
    expect(broadModel).toHaveClass('min-w-0', 'flex-1');
    expect(within(broadModel).getByTitle('Select model')).toBeInTheDocument();
    // Line two: model beside Apply on sm+, stacked above Apply below sm.
    expect(modelLine).toHaveClass('flex', 'flex-col', 'gap-2', 'sm:flex-row', 'sm:items-center');
    expect(modelLine).toContainElement(applyBtn());
    expect(applyBtn()).toHaveClass('shrink-0');
    expect(
      broadHarness.compareDocumentPosition(broadModel) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      broadModel.compareDocumentPosition(applyBtn()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('seeds edit rows and prefills the edited preset name', async () => {
    await renderEditor({ mode: 'edit', editingPresetId: 'preset-deep' });

    expect(screen.getByRole('heading', { name: 'Edit preset' })).toBeInTheDocument();
    expect(nameInput()).toHaveValue('Deep');
    await waitFor(() => {
      expect(nameInput().selectionStart).toBe(0);
      expect(nameInput().selectionEnd).toBe('Deep'.length);
    });
    expect(within(row('prime')).getByTitle('Select harness')).toHaveTextContent('Pi (SDK)');
  });

  it('orders rows like the team sidebar: permanent authored order, then ephemeral by class', async () => {
    await renderEditor({
      seeds: [
        remote('prompt-engineer', 'pi-sdk', 'provider/model-a', true),
        remote('prime'),
        remote('reviewer', 'pi-sdk', 'provider/model-a', true),
        remote('coordinator'),
        remote('architect', 'pi-sdk', 'provider/model-a', true),
        remote('researcher', 'pi-sdk', 'provider/model-a', true),
      ],
    });

    const header = screen.getByTestId('preset-editor-ephemeral-header');
    expect(header).toHaveTextContent('Ephemeral (4)');
    expect(header).toHaveClass(
      'border-t',
      'border-chatroom-border',
      'text-[10px]',
      'font-bold',
      'uppercase',
      'tracking-wide',
      'text-chatroom-text-muted'
    );
    expect(screen.getByText('Agents')).toBeInTheDocument();

    const followedBy = (first: HTMLElement, second: HTMLElement) =>
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING;
    // Permanent rows keep their seed (authored team) relative order.
    expect(followedBy(row('prime'), row('coordinator'))).toBeTruthy();
    expect(followedBy(row('coordinator'), header)).toBeTruthy();
    // Ephemeral rows follow the sidebar class order: planning, exploration,
    // review, work.
    expect(followedBy(header, row('architect'))).toBeTruthy();
    expect(followedBy(row('architect'), row('researcher'))).toBeTruthy();
    expect(followedBy(row('researcher'), row('reviewer'))).toBeTruthy();
    expect(followedBy(row('reviewer'), row('prompt-engineer'))).toBeTruthy();
  });

  it('shows no section header for a section with no rows', async () => {
    await renderEditor({
      seeds: [
        remote('architect', 'pi-sdk', 'provider/model-a', true),
        remote('reviewer', 'pi-sdk', 'provider/model-a', true),
      ],
    });

    expect(screen.getByTestId('preset-editor-ephemeral-header')).toHaveTextContent('Ephemeral (2)');
    expect(screen.queryByText('Agents')).toBeNull();
  });

  it('shows no Ephemeral header when no ephemeral rows exist', async () => {
    await renderEditor();

    expect(screen.queryByTestId('preset-editor-ephemeral-header')).toBeNull();
    expect(screen.getByText('Agents')).toBeInTheDocument();
  });

  it('filters rows by a case-insensitive role search and restores them when cleared', async () => {
    await renderEditor();

    const search = screen.getByLabelText('Search agents');
    expect(search).toBe(searchInput());
    expect(nameInput()).toHaveFocus();

    await userEvent.type(search, 'PRIM');

    expect(row('prime')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-editor-row-coordinator')).toBeNull();
    expect(screen.queryByTestId('preset-editor-row-billing-specialist')).toBeNull();
    expect(screen.getByText('Agents')).toBeInTheDocument();

    await userEvent.clear(search);

    expect(row('coordinator')).toBeInTheDocument();
    expect(row('prime')).toBeInTheDocument();
    expect(row('billing-specialist')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-editor-no-matches')).toBeNull();
  });

  it('shows a no-match message and keeps name, broad controls, and footer usable', async () => {
    await renderEditor();

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.type(searchInput(), 'zzz');

    expect(screen.getByTestId('preset-editor-no-matches')).toHaveTextContent(
      'No agents match \u201czzz\u201d.'
    );
    expect(screen.getByTestId('preset-editor-no-matches')).toHaveAttribute('role', 'status');
    expect(screen.queryByTestId('preset-editor-row-coordinator')).toBeNull();
    expect(screen.queryByTestId('preset-editor-row-prime')).toBeNull();
    expect(screen.queryByText('Agents')).toBeNull();
    expect(screen.queryByTestId('preset-editor-ephemeral-header')).toBeNull();
    expect(nameInput()).toHaveValue('Deep work');
    expect(broad()).toBeInTheDocument();
    expect(screen.getByTestId('preset-save-cancel')).toBeEnabled();
    expect(submitBtn()).toBeEnabled();
  });

  it('treats a whitespace-only search as no filter and trims a padded query', async () => {
    await renderEditor();

    await userEvent.type(searchInput(), '   ');
    expect(row('coordinator')).toBeInTheDocument();
    expect(row('prime')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-editor-no-matches')).toBeNull();

    await userEvent.clear(searchInput());
    await userEvent.type(searchInput(), ' prime ');
    expect(row('prime')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-editor-row-coordinator')).toBeNull();
    expect(screen.queryByTestId('preset-editor-no-matches')).toBeNull();
  });

  it('saves every complete row when the filter hides an edited row, without resetting it', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => savedResult());
    const { onClose } = await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await pickModel(row('prime'), /Model B/);
    await userEvent.type(searchInput(), 'coordinator');
    expect(screen.queryByTestId('preset-editor-row-prime')).toBeNull();

    await userEvent.clear(searchInput());
    expect(within(row('prime')).getByTitle('Select model: Provider / Model B')).toBeInTheDocument();

    await userEvent.type(searchInput(), 'coordinator');
    await userEvent.click(submitBtn());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith('Deep work', [
      { role: 'coordinator', agentHarness: 'pi-sdk', model: 'provider/model-a' },
      { role: 'prime', agentHarness: 'pi-sdk', model: 'provider/model-b' },
    ]);
  });

  it('shows only the matching section under a filter and recounts its header', async () => {
    await renderEditor({
      seeds: [
        remote('coordinator'),
        remote('architect', 'pi-sdk', 'provider/model-a', true),
        remote('researcher', 'pi-sdk', 'provider/model-a', true),
      ],
    });

    await userEvent.type(searchInput(), 'architect');

    expect(row('architect')).toBeInTheDocument();
    expect(screen.queryByTestId('preset-editor-row-coordinator')).toBeNull();
    expect(screen.queryByTestId('preset-editor-row-researcher')).toBeNull();
    expect(screen.getByTestId('preset-editor-ephemeral-header')).toHaveTextContent('Ephemeral (1)');
    expect(screen.queryByText('Agents')).toBeNull();
  });

  it('resets the agent search when the dialog reopens', async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      const openerRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={openerRef} type="button" onClick={() => setOpen(true)}>
            Opener
          </button>
          <PresetEditorDialog
            open={open}
            mode="create"
            seeds={COMPLETE_SEEDS}
            loadError={null}
            machineId="machine-1"
            harnesses={HARNESSES}
            modelsByHarness={MODELS}
            modelsLoading={false}
            limits={LIMITS}
            presets={[DEEP, FAST]}
            editingPresetId={null}
            finalFocusRef={openerRef}
            onClose={() => setOpen(false)}
            onSubmit={async () => savedResult()}
          />
        </>
      );
    }
    render(<Harness />);

    await userEvent.type(searchInput(), 'prime');
    expect(screen.queryByTestId('preset-editor-row-coordinator')).toBeNull();

    await userEvent.click(screen.getByTestId('preset-save-cancel'));
    await userEvent.click(screen.getByRole('button', { name: 'Opener' }));

    expect(searchInput()).toHaveValue('');
    expect(row('coordinator')).toBeInTheDocument();
    expect(nameInput()).toHaveFocus();
  });

  it('shows the custom row read-only with no controls', async () => {
    await renderEditor();

    expect(row('billing-specialist')).toHaveTextContent(
      'Custom agent \u2014 not included in presets'
    );
    expect(within(row('billing-specialist')).queryByTitle('Select harness')).toBeNull();
    expect(within(row('billing-specialist')).queryByTitle(/^Select model/)).toBeNull();
  });

  it('counts trimmed characters against the backend limit', async () => {
    await renderEditor();

    await userEvent.type(nameInput(), '  Deep work  ');

    expect(screen.getByTestId('preset-name-counter')).toHaveTextContent('9/40');
    expect(submitBtn()).toBeEnabled();
  });

  it('blocks a name longer than the backend limit', async () => {
    await renderEditor();

    await userEvent.type(nameInput(), 'x'.repeat(41));

    expect(screen.getByTestId('preset-name-error')).toHaveTextContent(
      'Use 40 characters or fewer.'
    );
    expect(screen.getByTestId('preset-name-counter')).toHaveClass('text-chatroom-status-error');
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(submitBtn()).toBeDisabled();
  });

  it('accepts exactly the backend limit', async () => {
    await renderEditor();

    await userEvent.type(nameInput(), 'x'.repeat(40));

    expect(submitBtn()).toBeEnabled();
  });

  it('shows the replace warning for another preset name but keeps the Save preset label', async () => {
    await renderEditor();

    await userEvent.type(nameInput(), 'deep');

    expect(screen.getByRole('heading', { name: 'Create preset' })).toBeInTheDocument();
    expect(screen.getByTestId('preset-replace-warning')).toHaveTextContent(
      'A preset named \u201cDeep\u201d exists. Saving replaces it for this machine and team.'
    );
    expect(submitBtn()).toHaveTextContent('Save preset');
  });

  it('does not warn when the edit name matches the edited preset', async () => {
    await renderEditor({ mode: 'edit', editingPresetId: 'preset-deep' });

    expect(screen.queryByTestId('preset-replace-warning')).toBeNull();
    expect(submitBtn()).toBeEnabled();
  });

  it('blocks a new name at the preset limit but still allows a replacement', async () => {
    const presets = Array.from(
      { length: LIMITS.presetLimit },
      (_unused, index) =>
        ({ presetId: `preset-${index}`, name: `Preset ${index}` }) as AgentModelPresetSummary
    );
    await renderEditor({ presets });

    await userEvent.type(nameInput(), 'New preset');

    expect(screen.getByTestId('preset-limit-warning')).toHaveTextContent(
      'You have 20 presets. Delete one before you save a new preset.'
    );
    expect(submitBtn()).toBeDisabled();

    await userEvent.clear(nameInput());
    await userEvent.type(nameInput(), 'preset 4');

    expect(screen.queryByTestId('preset-limit-warning')).toBeNull();
    expect(submitBtn()).toBeEnabled();
  });

  it('shows the saving state and blocks a second submit', async () => {
    let resolve!: (result: WriteAgentModelPresetResult) => void;
    const onSubmit = vi.fn(
      () =>
        new Promise<WriteAgentModelPresetResult>((done) => {
          resolve = done;
        })
    );
    const { onClose } = await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submitBtn());

    expect(submitBtn()).toBeDisabled();
    expect(submitBtn()).toHaveTextContent('Saving...');
    expect(screen.getByTestId('preset-save-cancel')).toBeDisabled();

    await userEvent.click(submitBtn());
    expect(onSubmit).toHaveBeenCalledTimes(1);

    resolve(savedResult());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it.each([
    ['invalid_entries', { outcome: 'invalid_entries', message: 'Bad entries.' }],
    ['stale_preset', { outcome: 'stale_preset', message: 'This preset changed.' }],
    ['invalid_name', { outcome: 'invalid_name', message: 'Use a valid name.', limits: LIMITS }],
    ['limit_reached', { outcome: 'limit_reached', message: 'You have 20 presets.', limit: 20 }],
    ['no_configuration', { outcome: 'no_configuration', message: 'No saved configuration.' }],
  ])('renders the %s message verbatim and stays open', async (_outcome, result) => {
    const onSubmit = vi.fn(async () => result as WriteAgentModelPresetResult);
    const { onClose } = await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submitBtn());

    expect(await screen.findByTestId('preset-save-error')).toHaveTextContent(
      (result as { message: string }).message
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('preset-editor-dialog')).toBeInTheDocument();
    expect(submitBtn()).toBeEnabled();
  });

  it('renders an unavailable reason verbatim', async () => {
    const onSubmit = vi.fn(
      async () =>
        ({
          outcome: 'unavailable',
          reason: { code: 'preset_not_found', message: 'This preset is no longer available.' },
        }) as WriteAgentModelPresetResult
    );
    await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submitBtn());

    expect(await screen.findByTestId('preset-save-error')).toHaveTextContent(
      'This preset is no longer available.'
    );
  });

  it('reports an unexpected failure and enables the primary again', async () => {
    const onSubmit = vi.fn(async () => {
      throw new Error('transport');
    });
    await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submitBtn());

    expect(await screen.findByTestId('preset-save-error')).toHaveTextContent(
      'Could not save the preset.'
    );
    expect(submitBtn()).toBeEnabled();
  });

  it('keeps values and retries after a failed save', async () => {
    const onSubmit = vi
      .fn()
      .mockResolvedValueOnce({ outcome: 'invalid_entries', message: 'Bad entries.' })
      .mockResolvedValueOnce(savedResult());
    const { onClose } = await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submitBtn());
    expect(await screen.findByTestId('preset-save-error')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('Deep work');

    await userEvent.click(submitBtn());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('applies the broad pair to every remote row and to no custom row', async () => {
    await renderEditor({ seeds: EMPTY_PAIR_SEEDS });

    expect(applyBtn()).toBeDisabled();
    await pickHarness(broad(), 'Pi \\(SDK\\)');
    expect(applyBtn()).toBeDisabled();
    await pickModel(broad(), /Model B/);
    expect(applyBtn()).toBeEnabled();

    await userEvent.click(applyBtn());

    const status = screen.getByTestId('preset-editor-applied-status');
    expect(status).toHaveTextContent('Applied to 2 agents.');
    expect(status).toHaveAttribute('role', 'status');
    expect(
      within(row('coordinator')).getByTitle('Select model: Provider / Model B')
    ).toHaveTextContent(/Model B/);
    expect(within(row('prime')).getByTitle('Select model: Provider / Model B')).toHaveTextContent(
      /Model B/
    );
    expect(row('billing-specialist')).toHaveTextContent(
      'Custom agent \u2014 not included in presets'
    );

    await userEvent.type(nameInput(), 'Broad preset');
    await userEvent.click(submitBtn());

    expect(screen.getByTestId('preset-editor-dialog')).toBeInTheDocument();
  });

  it('submits remote entries in seed order after one targeted row edit', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => savedResult());
    const { onClose } = await renderEditor({ onSubmit });

    await userEvent.type(nameInput(), '  Targeted  ');
    await pickModel(row('prime'), /Model B/);
    await userEvent.click(submitBtn());

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith('Targeted', [
      { role: 'coordinator', agentHarness: 'pi-sdk', model: 'provider/model-a' },
      { role: 'prime', agentHarness: 'pi-sdk', model: 'provider/model-b' },
    ]);
  });

  it('clears the row model when the row harness changes and blocks save', async () => {
    await renderEditor();

    await userEvent.type(nameInput(), 'Deep work');
    await pickHarness(row('prime'), 'Cursor \\(SDK\\)');

    expect(within(row('prime')).getByTitle('Select model')).toHaveTextContent('Model...');
    expect(submitBtn()).toBeDisabled();
    expect(screen.getByTestId('preset-editor-incomplete-hint')).toHaveTextContent('prime');
  });

  it('omits an empty optional row from the submit payload and enables save', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => savedResult());
    await renderEditor({
      seeds: [remote('coordinator'), remote('architect', '', '', true)],
      onSubmit,
    });

    await userEvent.type(nameInput(), 'Subset');

    expect(submitBtn()).toBeEnabled();
    expect(screen.queryByTestId('preset-editor-incomplete-hint')).toBeNull();

    await userEvent.click(submitBtn());

    expect(onSubmit).toHaveBeenCalledWith('Subset', [
      { role: 'coordinator', agentHarness: 'pi-sdk', model: 'provider/model-a' },
    ]);
  });

  it('blocks save when a permanent row is empty and names only blocking rows', async () => {
    await renderEditor({
      seeds: [remote('coordinator'), remote('builder', '', ''), remote('architect', '', '', true)],
    });

    await userEvent.type(nameInput(), 'Subset');

    expect(submitBtn()).toBeDisabled();
    const hint = screen.getByTestId('preset-editor-incomplete-hint');
    expect(hint).toHaveTextContent('Select a harness and model for: builder.');
    expect(hint).not.toHaveTextContent('architect');
  });

  it('blocks save when an optional row is partially filled', async () => {
    await renderEditor({
      seeds: [remote('coordinator'), remote('architect', 'pi-sdk', '', true)],
    });

    await userEvent.type(nameInput(), 'Subset');

    expect(submitBtn()).toBeDisabled();
    expect(screen.getByTestId('preset-editor-incomplete-hint')).toHaveTextContent('architect');
  });

  it('blocks save when no remote row is complete', async () => {
    await renderEditor({
      seeds: [remote('architect', '', '', true), remote('reviewer', '', '', true)],
    });

    await userEvent.type(nameInput(), 'Subset');

    expect(submitBtn()).toBeDisabled();
    expect(screen.queryByTestId('preset-editor-incomplete-hint')).toBeNull();
  });

  it('re-saves a subset preset in edit mode without filling omitted optional roles', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => savedResult());
    await renderEditor({
      mode: 'edit',
      editingPresetId: 'preset-deep',
      seeds: [remote('coordinator'), remote('builder'), remote('architect', '', '', true)],
      onSubmit,
    });

    expect(submitBtn()).toBeEnabled();

    await userEvent.click(submitBtn());

    expect(onSubmit).toHaveBeenCalledWith('Deep', [
      { role: 'coordinator', agentHarness: 'pi-sdk', model: 'provider/model-a' },
      { role: 'builder', agentHarness: 'pi-sdk', model: 'provider/model-a' },
    ]);
  });

  it('submits an optional row completed in edit mode', async () => {
    const onSubmit = vi.fn<SubmitFn>(async () => savedResult());
    await renderEditor({
      mode: 'edit',
      editingPresetId: 'preset-deep',
      seeds: [remote('coordinator'), remote('builder'), remote('architect', '', '', true)],
      onSubmit,
    });

    await pickHarness(row('architect'), 'Pi \\(SDK\\)');
    await pickModel(row('architect'), /Model A/);

    expect(submitBtn()).toBeEnabled();

    await userEvent.click(submitBtn());

    expect(onSubmit).toHaveBeenCalledWith('Deep', [
      { role: 'coordinator', agentHarness: 'pi-sdk', model: 'provider/model-a' },
      { role: 'builder', agentHarness: 'pi-sdk', model: 'provider/model-a' },
      { role: 'architect', agentHarness: 'pi-sdk', model: 'provider/model-a' },
    ]);
  });

  it('shows the loading state with a disabled save and an enabled cancel', async () => {
    await renderEditor({ seeds: undefined });

    expect(screen.getByText('Loading agents...')).toBeInTheDocument();
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('h-[min(82dvh,40rem)]');
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('sm:max-w-4xl');
    expect(submitBtn()).toBeDisabled();
    expect(screen.getByTestId('preset-save-cancel')).toBeEnabled();
  });

  it('shows the empty state and disables save', async () => {
    await renderEditor({ seeds: [] });

    expect(screen.getByTestId('preset-editor-empty')).toHaveTextContent('No agents in this team.');
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('h-[min(82dvh,40rem)]');
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('sm:max-w-4xl');
    expect(submitBtn()).toBeDisabled();
  });

  it('shows the load error verbatim with an enabled cancel', async () => {
    await renderEditor({ seeds: undefined, loadError: 'This preset is no longer available.' });

    const alert = screen.getByTestId('preset-editor-error');
    expect(alert).toHaveTextContent('This preset is no longer available.');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('h-[min(82dvh,40rem)]');
    expect(screen.getByTestId('preset-editor-dialog').className).toContain('sm:max-w-4xl');
    expect(submitBtn()).toBeDisabled();
    expect(screen.getByTestId('preset-save-cancel')).toBeEnabled();
  });

  it('confirms discarding a dirty form and can keep editing', async () => {
    const { onClose } = await renderEditor();

    await userEvent.type(nameInput(), 'Changed');
    await userEvent.click(screen.getByTestId('preset-save-cancel'));

    expect(screen.getByText('Discard your changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('preset-editor-keep-editing'));
    expect(screen.queryByText('Discard your changes?')).toBeNull();
    expect(nameInput()).toHaveValue('Changed');

    await userEvent.click(screen.getByTestId('preset-save-cancel'));
    await userEvent.click(screen.getByTestId('preset-editor-discard'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes a clean form without the discard confirm', async () => {
    const { onClose } = await renderEditor({ mode: 'edit', editingPresetId: 'preset-deep' });

    await userEvent.click(screen.getByTestId('preset-save-cancel'));

    expect(screen.queryByText('Discard your changes?')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the opener after a successful save', async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      const openerRef = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button ref={openerRef} type="button">
            Opener
          </button>
          <PresetEditorDialog
            open={open}
            mode="create"
            seeds={COMPLETE_SEEDS}
            loadError={null}
            machineId="machine-1"
            harnesses={HARNESSES}
            modelsByHarness={MODELS}
            modelsLoading={false}
            limits={LIMITS}
            presets={[DEEP, FAST]}
            editingPresetId={null}
            finalFocusRef={openerRef}
            onClose={() => setOpen(false)}
            onSubmit={async () => savedResult()}
          />
        </>
      );
    }
    render(<Harness />);

    await userEvent.type(nameInput(), 'Deep work');
    await userEvent.click(submitBtn());

    await waitFor(() => expect(screen.getByRole('button', { name: 'Opener' })).toHaveFocus());
  });
});

describe('PresetEditorDialog long provider label', () => {
  const gatewaySeed: PresetEditorSeedRow[] = [
    {
      role: 'coordinator',
      agentType: 'remote',
      agentHarness: 'pi-sdk',
      model: GATEWAY_MODEL,
      optional: false,
    },
  ];

  it('shows the model name first in the row trigger when the model is in the catalog', async () => {
    await renderEditor({
      seeds: gatewaySeed,
      modelsByHarness: { 'pi-sdk': [GATEWAY_MODEL] },
    });

    const trigger = within(row('coordinator')).getByTitle(
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    // The trigger truncates from the end (CSS `truncate`). A provider-first
    // label therefore hides the model name in narrow desktop columns and on
    // mobile. The visible label must lead with the model name at any width.
    expect(trigger.textContent?.trim()).toMatch(/^Deepseek V4\.1 Flash\b/);
  });

  it('shows the model name first in the row trigger for an unresolved saved gateway model', async () => {
    await renderEditor({
      seeds: gatewaySeed,
      modelsByHarness: { 'pi-sdk': ['opencode-go/deepseek-v4.1-flash'] },
    });

    const trigger = within(row('coordinator')).getByTitle(
      'Select model: chatroom-local-ai-gateway / Deepseek V4.1 Flash'
    );
    expect(trigger.textContent?.trim()).toMatch(/^Deepseek V4\.1 Flash\b/);
  });

  it('keeps the full provider and model label available on the trigger', async () => {
    await renderEditor({
      seeds: gatewaySeed,
      modelsByHarness: { 'pi-sdk': [GATEWAY_MODEL] },
    });

    const trigger = within(row('coordinator')).getByTitle(
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    expect(trigger).toHaveAttribute(
      'title',
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    expect(trigger).toHaveAttribute(
      'aria-label',
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
  });
});
