import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExplorerContent } from './ChatroomDashboard';
import type { EditorTab, UseFileTabsReturn } from './workspace/hooks/useFileTabs';

const idleMutation = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const mockGitState = vi.hoisted(() => ({ value: { status: 'loading' } as { status: string } }));
const mockOpenExternalUrl = vi.hoisted(() => vi.fn());

vi.mock('convex-helpers/react/sessions', () => ({
  useSessionMutation: () => idleMutation,
  useSessionQuery: () => null,
}));

vi.mock('@workspace/backend/convex/_generated/api', () => {
  // A stable deep stub: the agentic panel reaches for several `api.web.*` refs and only
  // identity matters, so a memoized proxy keeps the mock from listing every query by hand.
  const nodes = new Map<string, unknown>();
  const node = (path: string): unknown => {
    const cached = nodes.get(path);
    if (cached) return cached;
    const created = new Proxy(
      {},
      {
        get(_target, key) {
          if (key === 'then') return undefined;
          return node(`${path}.${String(key)}`);
        },
      }
    );
    nodes.set(path, created);
    return created;
  };
  return { api: node('api') };
});

vi.mock('@/lib/navigation', () => ({
  openExternalUrl: mockOpenExternalUrl,
}));

vi.mock('./workspace/hooks/useFileContent', () => ({
  useFileContent: vi.fn(() => null),
}));

const tabs: EditorTab[] = [{ kind: 'file', filePath: 'src/a.ts', name: 'a.ts', isPinned: true }];

const fileTabs = {
  tabs,
  activeTabPath: 'src/a.ts',
  activeTabKey: 'src/a.ts',
  expandedTabPath: null,
  expandedPane: null,
  openPreview: vi.fn(),
  pinTab: vi.fn(),
  closeTab: vi.fn(),
  closeOtherTabs: vi.fn(),
  setActiveTab: vi.fn(),
  toggleExpanded: vi.fn(),
  togglePreviewExpanded: vi.fn(),
  renamePath: vi.fn(),
  openAgenticQueryTab: vi.fn(),
  closeAgenticQueryTab: vi.fn(),
  rightTabs: [],
  activeRightTabKey: null,
  openRight: vi.fn(),
  closeRight: vi.fn(),
  setActiveRightTab: vi.fn(),
  navigateActivePreview: vi.fn(),
  editorSplit: null,
  moveTabToSecondaryPane: vi.fn(),
  moveTabToPrimaryPane: vi.fn(),
  setActiveSecondaryTab: vi.fn(),
  closeSecondarySplit: vi.fn(),
  handleEditorSplitDrop: vi.fn(),
  editorSplitLayoutEpoch: 0,
} satisfies UseFileTabsReturn;

const defaultProps = {
  fileTabs,
  activeWorkspace: {
    workspaceId: 'ws-1',
    machineId: 'machine-1',
    workingDir: '/workspace',
  },
  autocompleteFiles: [],
  hasAutocompleteWorkspace: false,
  onAtTriggerActivate: vi.fn(),
  onOpenPreview: vi.fn(),
  onOpenTableView: vi.fn(),
  agenticFocusToken: 0,
  fileMenuHandlers: {
    onCopied: vi.fn(),
    onCopyError: vi.fn(),
    onDownloadStart: vi.fn(),
    onDownloadError: vi.fn(),
  },
};

const agenticTabs: EditorTab[] = [
  {
    kind: 'agentic-query',
    queryId: 'q-1',
    mode: 'search',
    name: 'Agentic Search',
    isPinned: true,
  },
];

const agenticFileTabs = {
  ...fileTabs,
  tabs: agenticTabs,
  activeTabPath: null,
  activeTabKey: 'agentic-query:q-1',
} satisfies UseFileTabsReturn;

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockGitState.value = { status: 'loading' };
  mockOpenExternalUrl.mockReset();
});

describe('ExplorerContent room mode empty state', () => {
  it('shows the room waiting copy when a breakout room has no workspace yet', () => {
    render(
      <ExplorerContent
        {...defaultProps}
        activeWorkspace={null}
        noWorkspaceCopy="Workspace appears when the room starts."
      />
    );

    expect(screen.getByText('Workspace appears when the room starts.')).toBeInTheDocument();
    expect(screen.queryByText('No files open')).toBeNull();
    expect(
      screen.queryByText(
        'Select a file from the explorer to view it, or press Cmd+Shift+F to search'
      )
    ).toBeNull();
  });

  it('keeps the main-room empty state when no room copy is given', () => {
    render(<ExplorerContent {...defaultProps} activeWorkspace={null} />);

    expect(screen.getByText('No files open')).toBeInTheDocument();
    expect(screen.queryByText('Workspace appears when the room starts.')).toBeNull();
  });
});

describe('ExplorerContent room mode agentic tabs', () => {
  it('replaces an agentic tab with the notice in a breakout room', () => {
    render(<ExplorerContent {...defaultProps} fileTabs={agenticFileTabs} agenticUnavailable />);

    const notice = screen.getByTestId('breakout-feature-notice');
    expect(notice).toHaveAttribute('data-kind', 'agentic');
    expect(notice).toHaveTextContent("Agentic queries aren't available in breakout rooms.");
  });

  it('renders the agentic tab normally in a main room', () => {
    render(<ExplorerContent {...defaultProps} fileTabs={agenticFileTabs} />);

    expect(screen.queryByTestId('breakout-feature-notice')).toBeNull();
  });
});
