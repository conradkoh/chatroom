'use client';

import { isMainRoomHarness } from '@workspace/backend/src/domain/entities/agent';
import { Star, X } from 'lucide-react';
import { memo } from 'react';

import type { MachineConfigEntry } from '../../features/machine-config/types/machineConfig';
import { getModelDisplayLabel, getHarnessDisplayName } from '../../types/machine';
import type { AgentHarness } from '../../types/machine';
import { ConfigFavoriteRowActions } from '../ConfigFavoriteRowActions';
import { HarnessModelConfigRow } from '../HarnessModelConfigRow';

interface MachineConfigQuickPickProps {
  favorites: MachineConfigEntry[];
  recommended: MachineConfigEntry[];
  currentHarness: AgentHarness | null;
  currentModel: string | null;
  disabled?: boolean;
  onApply: (entry: MachineConfigEntry) => void;
  onToggleFavorite: (entry: MachineConfigEntry) => void;
  onRemoveFavorite: (entry: MachineConfigEntry) => void;
  onMoveFavorite: (fromIndex: number, toIndex: number) => void;
  onDismissRecommended: (entry: MachineConfigEntry) => void;
}

// fallow-ignore-next-line complexity
export const MachineConfigQuickPick = memo(function MachineConfigQuickPick({
  favorites,
  recommended,
  disabled = false,
  onApply,
  onToggleFavorite,
  onRemoveFavorite,
  onMoveFavorite,
  onDismissRecommended,
}: MachineConfigQuickPickProps) {
  // Hide non-main-room rows without disturbing the stored favourite indices.
  const visibleFavorites = favorites
    .map((fav, index) => ({ fav, index }))
    .filter(({ fav }) => isMainRoomHarness(fav.agentHarness));
  const visibleRecommended = recommended.filter((rec) => isMainRoomHarness(rec.agentHarness));

  if (visibleFavorites.length === 0 && visibleRecommended.length === 0) return null;

  return (
    <div className="space-y-2" data-testid="machine-config-quick-pick">
      {/* Favorites */}
      {visibleFavorites.length > 0 && (
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted mb-1">
            Favorites
          </div>
          <div className="space-y-0.5">
            {visibleFavorites.map(({ fav, index }) => (
              <HarnessModelConfigRow
                key={`${fav.agentHarness}|${fav.model}`}
                harnessLabel={getHarnessDisplayName(fav.agentHarness)}
                modelLabel={getModelDisplayLabel(fav.model)}
                starred
                disabled={disabled}
                onApply={() => onApply(fav)}
                actions={
                  <ConfigFavoriteRowActions
                    disabled={disabled}
                    onMoveUp={() => onMoveFavorite(index, index - 1)}
                    onMoveDown={() => onMoveFavorite(index, index + 1)}
                    onRemove={() => onRemoveFavorite(fav)}
                  />
                }
              />
            ))}
          </div>
        </div>
      )}

      {/* Recommended */}
      {visibleRecommended.length > 0 && (
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted mb-1">
            Recommended
          </div>
          <div className="space-y-0.5">
            {visibleRecommended.map((rec) => (
              <HarnessModelConfigRow
                key={`rec-${rec.agentHarness}|${rec.model}`}
                harnessLabel={getHarnessDisplayName(rec.agentHarness)}
                modelLabel={getModelDisplayLabel(rec.model)}
                disabled={disabled}
                onApply={() => onApply(rec)}
                actions={
                  <>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onToggleFavorite(rec)}
                      className="p-0.5 text-chatroom-text-muted hover:text-chatroom-status-warning disabled:opacity-30"
                      title="Add to favorites"
                      aria-label="Add to favorites"
                    >
                      <Star size={12} />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onDismissRecommended(rec)}
                      className="p-0.5 text-chatroom-text-muted hover:text-chatroom-status-error disabled:opacity-30"
                      title="Dismiss"
                      aria-label="Dismiss"
                    >
                      <X size={12} />
                    </button>
                  </>
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
