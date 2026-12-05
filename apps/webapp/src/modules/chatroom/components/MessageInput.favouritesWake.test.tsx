import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AttachmentsProvider } from '../attachments';
import { MessageInput } from './MessageInput';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  send: vi.fn().mockResolvedValue('message-id'),
  apply: vi.fn(),
  sessionId: 'session-1' as string | null,
}));

vi.mock('convex/react', () => ({ useConvex: () => ({ query: mocks.query }) }));
vi.mock('convex-helpers/react/sessions', () => ({
  useSessionId: () => [mocks.sessionId],
  useSessionMutation: (fn: string) =>
    fn === 'agents:applyTopAgentFavorites' ? mocks.apply : mocks.send,
}));
vi.mock('@workspace/backend/convex/_generated/api', () => ({
  api: {
    messages: { sendMessage: 'messages:sendMessage' },
    agents: {
      getAgentFavoritePlan: 'agents:getAgentFavoritePlan',
      applyTopAgentFavorites: 'agents:applyTopAgentFavorites',
    },
    workspaceFiles: {
      generateWorkspaceFileUploadUrl: 'workspaceFiles:generateWorkspaceFileUploadUrl',
      requestFileWrite: 'workspaceFiles:requestFileWrite',
      discardUnattachedWorkspaceUpload: 'workspaceFiles:discardUnattachedWorkspaceUpload',
    },
  },
}));

const token = { teamStructureId: 'trio', updatedAt: 4 };
const offer = {
  workspaceId: 'workspace-1',
  workspaceLabel: '/repo',
  role: 'builder',
  kind: 'change',
  favourite: { agentHarness: 'opencode-sdk', model: 'favourite-model' },
  previous: { agentHarness: 'opencode-sdk', model: 'old-model' },
  expectedRequestId: 'request-1',
};

beforeAll(() => {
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
});

function renderComposer() {
  return render(
    <AttachmentsProvider>
      <MessageInput chatroomId="room-1" />
    </AttachmentsProvider>
  );
}

function typeDraft(text = 'hello team') {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
}

function beforeEachSetup() {
  mocks.query.mockReset();
  mocks.send.mockReset().mockResolvedValue('message-id');
  mocks.apply.mockReset().mockResolvedValue({
    outcome: 'complete',
    appliedCount: 1,
    slots: [{ role: 'builder', outcome: 'saved' }],
  });
  mocks.sessionId = 'session-1';
  localStorage.clear();
}

describe('MessageInput favourites wake flow', () => {
  beforeEach(beforeEachSetup);

  it('shows a busy send affordance, then waits for review before sending', async () => {
    let resolve!: (value: unknown) => void;
    mocks.query.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    renderComposer();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(screen.getByRole('button', { name: 'Checking favourite models' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    expect(mocks.query).toHaveBeenCalledWith('agents:getAgentFavoritePlan', {
      sessionId: 'session-1',
      chatroomId: 'room-1',
      mode: 'wake',
    });
    await act(async () => resolve({ activeTeam: token, workspaceCount: 1, offers: [offer] }));
    expect(screen.getByText('Send with your favourite models?')).toBeInTheDocument();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('applies the reviewed plan, then sends once', async () => {
    mocks.query.mockResolvedValue({ activeTeam: token, workspaceCount: 1, offers: [offer] });
    renderComposer();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Send with your favourite models?');
    fireEvent.click(screen.getByRole('button', { name: 'Use favourites & send' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.apply).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'start', expectedTeam: token })
    );
  });

  it('sends once with the no_session notice when the session is missing', async () => {
    mocks.sessionId = null;
    renderComposer();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.query).not.toHaveBeenCalled();
    expect(await screen.findByTestId('composer-favourites-not-checked')).toHaveTextContent(
      'this browser session is not ready'
    );
  });

  it('queries the plan once and sends once when send is pressed twice while checking', async () => {
    let resolve!: (value: unknown) => void;
    mocks.query.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      })
    );
    renderComposer();
    typeDraft();
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });

    expect(mocks.query).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ activeTeam: token, workspaceCount: 0, offers: [] }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it('ignores Escape while favourites are saving', async () => {
    mocks.query.mockResolvedValue({ activeTeam: token, workspaceCount: 1, offers: [offer] });
    mocks.apply.mockReturnValue(new Promise(() => {}));
    renderComposer();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Send with your favourite models?');
    fireEvent.click(screen.getByRole('button', { name: 'Use favourites & send' }));
    const dialog = screen.getByRole('alertdialog');
    await waitFor(() =>
      expect(screen.getByTestId('start-favourites-use')).toHaveTextContent('Saving favourites…')
    );
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByTestId('start-favourites-cancel')).toBeDisabled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('sends with current without applying', async () => {
    mocks.query.mockResolvedValue({ activeTeam: token, workspaceCount: 1, offers: [offer] });
    renderComposer();
    typeDraft('keep this');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Send with your favourite models?');
    fireEvent.click(screen.getByRole('button', { name: 'Send with current' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it('preserves the draft and sends nothing on cancel', async () => {
    mocks.query.mockResolvedValue({ activeTeam: token, workspaceCount: 1, offers: [offer] });
    renderComposer();
    typeDraft('keep this');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Send with your favourite models?');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.send).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox')).toHaveValue('keep this');
  });

  it('sends immediately for an empty plan and sends with a warning when the check fails', async () => {
    mocks.query.mockResolvedValue({ activeTeam: token, workspaceCount: 0, offers: [] });
    const emptyPlanView = renderComposer();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('start-favourites-dialog')).not.toBeInTheDocument();

    emptyPlanView.unmount();
    mocks.send.mockClear();
    localStorage.clear();
    mocks.query.mockRejectedValue(new Error('offline'));
    renderComposer();
    typeDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('composer-favourites-not-checked')).toHaveTextContent(
      'Your message was sent.'
    );
  });
});
