# machine-config feature

Client-side state and hooks for machine harness/model favorites and usage-based recommendations.

## Layout

| Path                                          | Role                                                                                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stores/machineConfigUsageStore.ts`           | Device-local frécency (localStorage)                                                                                                                                   |
| `hooks/useMachineConfigUsage.ts`              | React binding for usage store                                                                                                                                          |
| `hooks/useMachineConfigFavorites.ts`          | Convex-backed favorites + composes usage hook                                                                                                                          |
| `types/machineConfig.ts`                      | MachineConfigEntry type + helpers                                                                                                                                      |
| `lib/computeRecommendedMachineConfigs.ts`     | Ranking logic for config recommendations                                                                                                                               |
| `lib/favoriteDefaults.ts`                     | Favourite default rule: harness, model, blocked check                                                                                                                  |
| `lib/machineConfigScopeKey.ts`                | Machine-scoped scope key helpers                                                                                                                                       |
| `hooks/useApplyTopFavoriteModels.ts`          | Loads each role's favourites and applies each role's top favourite via `agents.applyConfig`; restarts changed running agents only                                      |
| `lib/topFavoriteModels.ts`                    | Top favourite per role + apply-result feedback copy                                                                                                                    |
| `components/ApplyTopFavoriteModelsButton.tsx` | Context-driven "apply top favourites" button (icon / labelled variants)                                                                                                |
| `lib/favoriteStartMismatches.ts`              | Pure detection of (workspace, role) pairs whose start config differs from the top favourite                                                                            |
| `lib/applyFavoriteConfigs.ts`                 | Save-only `agents.saveConfig` loop for the start flow (`applyFavoriteConfigs`) and `applyFavoriteConfigsAndRestart` wrapping `agents.applyConfig` for the apply button |
| `hooks/useStartAgentsWithFavorites.ts`        | Start-flow controller: checks favourites on demand when a start is requested, then prompts, applies or starts                                                          |
| `components/StartWithFavoritesDialog.tsx`     | Confirmation dialog for the start prompt (presentational; the controller owns its state)                                                                               |

Favouriting a model inserts it at index 0 of that role's favourites, so it is the first row of the
`Favorites` list and the entry the favourite-default and apply-top-favourites flows pick. Index 0 is
the top favourite everywhere in this feature (`lib/favoriteDefaults.ts`, `lib/topFavoriteModels.ts`,
`lib/favoriteStartMismatches.ts`); unfavouriting and the move up/down controls edit the same stored
order.

Favourites are checked on demand, when a start is requested, not on render. Choosing `Use favourites & start` persists each favourite via `agents.saveConfig`, so later starts use it too.

A role that is running or starting anywhere in the chatroom is skipped by the start check, so the flow never prompts about that role or writes its start config while it runs. Running status is chatroom-wide and keyed per role (one status row per role). When status is unknown nothing is skipped, so the check never suppresses a prompt it cannot justify.

Server favorites API: `services/backend/convex/machineConfigFavorites.ts`

Shared types: `types/machine.ts` (AgentHarness stays shared).

See [chatroom-store-conventions.md](../../../../../../docs/developer/chatroom-store-conventions.md) for the full convention and remaining migration checklist.
