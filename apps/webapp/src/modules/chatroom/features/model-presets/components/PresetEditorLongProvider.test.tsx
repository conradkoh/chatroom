import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PresetEditorDialog } from './PresetEditorDialog';
import type { HarnessOption } from '../../../direct-harness/hooks/useHarnessConfig';
import type { PresetEditorSeedRow } from '../types/modelPresets';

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

const HARNESSES: HarnessOption[] = [
  { name: 'pi-sdk', displayName: 'Pi (SDK)', agents: [], providers: [] },
];

const GATEWAY_MODEL = 'chatroom-local-ai-gateway/deepseek-v4.1-flash';

async function renderEditor(model: string, modelsByHarness: Record<string, readonly string[]>) {
  const finalFocusRef = { current: null };
  const seeds: PresetEditorSeedRow[] = [
    { role: 'coordinator', agentType: 'remote', agentHarness: 'pi-sdk', model },
  ];
  render(
    <PresetEditorDialog
      open
      mode="create"
      seeds={seeds}
      loadError={null}
      machineId="machine-1"
      harnesses={HARNESSES}
      modelsByHarness={modelsByHarness}
      modelsLoading={false}
      limits={{ nameMaxLength: 40, presetLimit: 20 }}
      presets={[]}
      editingPresetId={null}
      finalFocusRef={finalFocusRef}
      onClose={vi.fn()}
      onSubmit={async () =>
        ({ outcome: 'saved', presetId: 'p1', name: 'X', replaced: false }) as never
      }
    />
  );
  await waitFor(() => expect(screen.getByTestId('preset-name-input')).toHaveFocus());
  return screen.getByTestId('preset-editor-row-coordinator');
}

describe('PresetEditorDialog long provider label', () => {
  it('shows the model name first in the row trigger when the model is in the catalog', async () => {
    const row = await renderEditor(GATEWAY_MODEL, { 'pi-sdk': [GATEWAY_MODEL] });
    const trigger = within(row).getByTitle(
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    // The trigger truncates from the end (CSS `truncate`). A provider-first
    // label therefore hides the model name in narrow desktop columns and on
    // mobile. The visible label must lead with the model name at any width.
    expect(trigger.textContent?.trim()).toMatch(/^Deepseek V4\.1 Flash\b/);
  });

  it('shows the model name first in the row trigger for an unresolved saved gateway model', async () => {
    const row = await renderEditor(GATEWAY_MODEL, {
      'pi-sdk': ['opencode-go/deepseek-v4.1-flash'],
    });
    const trigger = within(row).getByTitle(
      'Select model: chatroom-local-ai-gateway / Deepseek V4.1 Flash'
    );
    expect(trigger.textContent?.trim()).toMatch(/^Deepseek V4\.1 Flash\b/);
  });

  it('keeps the full provider and model label available on the trigger', async () => {
    const row = await renderEditor(GATEWAY_MODEL, { 'pi-sdk': [GATEWAY_MODEL] });
    const trigger = within(row).getByTitle(
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    const accessible = `${trigger.getAttribute('title') ?? ''} ${trigger.getAttribute('aria-label') ?? ''}`;
    expect(accessible).toMatch(/chatroom-local-ai-gateway|Chatroom Local AI Gateway/);
    expect(accessible).toMatch(/Deepseek V4\.1 Flash/);
    expect(trigger.getAttribute('title')).toBe(
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
    expect(trigger.getAttribute('aria-label')).toBe(
      'Select model: Chatroom Local AI Gateway / Deepseek V4.1 Flash'
    );
  });
});
