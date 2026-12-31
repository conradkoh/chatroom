import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ModelPickerField } from './ModelPickerField';

vi.mock('@/hooks/useIsDesktop', () => ({
  useIsDesktop: () => true,
}));

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionQuery: () => null,
  useSessionMutation: () => vi.fn(),
}));

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

const UNAVAILABLE_LABEL =
  'Selected model is unavailable — check the AI Gateway or choose another model';

function openPicker() {
  fireEvent.click(screen.getByTitle(/^Select model/));
}

describe('ModelPickerField gateway states', () => {
  it('keeps a saved gateway model visible with warning and only direct groups when absent', () => {
    render(
      <ModelPickerField
        machineId="machine-1"
        harness="opencode-sdk"
        availableModels={['opencode-go/deepseek-v4.1-flash[thinking=high]']}
        value="chatroom-local-ai-gateway/deepseek-v4.1-flash"
        onValueChange={vi.fn()}
      />
    );

    const trigger = screen.getByTitle(
      'Select model: chatroom-local-ai-gateway / Deepseek V4.1 Flash'
    );
    expect(trigger).toHaveTextContent('Deepseek V4.1 Flash / chatroom-local-ai-gateway');
    expect(trigger.getAttribute('aria-label')).toBe(
      'Select model: chatroom-local-ai-gateway / Deepseek V4.1 Flash'
    );
    expect(screen.getByLabelText(UNAVAILABLE_LABEL)).toBeInTheDocument();

    openPicker();
    expect(screen.getByText('opencode-go · direct')).toBeInTheDocument();
    expect(screen.queryByText('chatroom-local-ai-gateway')).toBeNull();
  });

  it('shows a loading state without the unavailable warning while the catalog resolves', () => {
    render(
      <ModelPickerField
        machineId="machine-1"
        harness="opencode-sdk"
        availableModels={[]}
        value="chatroom-local-ai-gateway/deepseek-v4.1-flash"
        onValueChange={vi.fn()}
        isLoading
      />
    );

    const trigger = screen.getByTitle('Loading models…');
    expect(trigger).toHaveTextContent('Loading models…');
    expect(screen.queryByLabelText(UNAVAILABLE_LABEL)).toBeNull();
  });

  it('shows no unavailable warning when the saved gateway model is present', () => {
    render(
      <ModelPickerField
        machineId="machine-1"
        harness="opencode-sdk"
        availableModels={[
          'opencode-go/deepseek-v4.1-flash',
          'chatroom-local-ai-gateway/deepseek-v4.1-flash',
        ]}
        value="chatroom-local-ai-gateway/deepseek-v4.1-flash"
        onValueChange={vi.fn()}
      />
    );

    expect(screen.queryByLabelText(UNAVAILABLE_LABEL)).toBeNull();
    openPicker();
    expect(screen.getByText('opencode-go · direct')).toBeInTheDocument();
    expect(screen.getByText('chatroom-local-ai-gateway')).toBeInTheDocument();
  });

  it('keeps the Model... placeholder and no warning when the value is empty', () => {
    render(
      <ModelPickerField
        machineId="machine-1"
        harness="opencode-sdk"
        availableModels={['opencode-go/deepseek-v4.1-flash']}
        value=""
        onValueChange={vi.fn()}
      />
    );

    expect(screen.getByTitle('Select model')).toHaveTextContent('Model...');
    expect(screen.queryByLabelText(UNAVAILABLE_LABEL)).toBeNull();
  });
});
