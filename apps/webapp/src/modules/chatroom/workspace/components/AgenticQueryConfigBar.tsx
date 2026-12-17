'use client';

import { Settings2 } from 'lucide-react';
import { memo, useState } from 'react';

import { AgenticQueryConfigModal } from './AgenticQueryConfigModal';

import type { UseMachineModelFilterResult } from '@/modules/chatroom/components/model-selection';
import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';
import type { ProviderOption } from '@/modules/chatroom/direct-harness/components/harness-selectors/types';
import type { HarnessOption } from '@/modules/chatroom/direct-harness/hooks/useHarnessConfig';
import { SearchConfigFavoriteDropdown } from '@/modules/chatroom/features/search-config/components/SearchConfigFavoriteDropdown';
import type { SearchConfigEntry } from '@/modules/chatroom/features/search-config/types/searchConfig';

export interface AgenticQueryConfigBarProps {
  workspaceId: string;
  harnesses: HarnessOption[];
  harnessName: string;
  selectedModel: string;
  providers: ProviderOption[];
  isModelHidden?: (modelKey: string) => boolean;
  favorites: SearchConfigEntry[];
  currentEntry: SearchConfigEntry | null;
  disabled?: boolean;
  onApplyConfig: (entry: SearchConfigEntry) => void;
  onAddFavorite: (entry: SearchConfigEntry) => void;
  onRemoveFavorite: (entry: SearchConfigEntry) => void;
  onMoveFavorite: (fromIndex: number, toIndex: number) => void;
  isFavorite: (entry: SearchConfigEntry) => boolean;
  onHarnessChange: (name: string) => void;
  onModelChange: (modelKey: string) => void;
  filter: UseMachineModelFilterResult;
}

export const AgenticQueryConfigBar = memo(function AgenticQueryConfigBar({
  workspaceId,
  harnesses,
  harnessName,
  selectedModel,
  providers,
  isModelHidden,
  favorites,
  currentEntry,
  disabled = false,
  onApplyConfig,
  onAddFavorite,
  onRemoveFavorite,
  onMoveFavorite,
  isFavorite: checkFavorite,
  onHarnessChange,
  onModelChange,
  filter,
}: AgenticQueryConfigBarProps) {
  const [configModalOpen, setConfigModalOpen] = useState(false);

  return (
    <div data-testid="agentic-query-config-bar" className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0" data-testid="search-config-favorite-dropdown">
          <SearchConfigFavoriteDropdown
            favorites={favorites}
            harnesses={harnesses}
            currentEntry={currentEntry}
            disabled={disabled}
            onApply={onApplyConfig}
            isFavorite={checkFavorite}
          />
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setConfigModalOpen(true)}
          className={`flex items-center gap-1 px-2 py-1 ${chatroomLabelClassName} shrink-0 bg-chatroom-bg-tertiary border border-chatroom-border text-chatroom-text-muted hover:text-chatroom-text-primary hover:border-chatroom-border-strong disabled:opacity-50 disabled:cursor-not-allowed`}
          title="Configure"
        >
          <Settings2 size={12} />
          Configure
        </button>
      </div>

      <AgenticQueryConfigModal
        open={configModalOpen}
        onOpenChange={setConfigModalOpen}
        workspaceId={workspaceId}
        harnesses={harnesses}
        harnessName={harnessName}
        onHarnessChange={onHarnessChange}
        providers={providers}
        selectedModel={selectedModel}
        onModelChange={onModelChange}
        isModelHidden={isModelHidden}
        filter={filter}
        currentEntry={currentEntry}
        isFavorite={checkFavorite}
        onAddFavorite={onAddFavorite}
        onApplyConfig={onApplyConfig}
        onRemoveFavorite={onRemoveFavorite}
        onMoveFavorite={onMoveFavorite}
        favorites={favorites}
        disabled={disabled}
      />
    </div>
  );
});
