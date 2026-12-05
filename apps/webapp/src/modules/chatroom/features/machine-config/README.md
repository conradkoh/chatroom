# machine-config feature

Client-side state and hooks for machine harness/model favorites and usage-based recommendations.

## Layout

| Path                                          | Role                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stores/machineConfigUsageStore.ts`           | Device-local frécency (localStorage)                                                                                                                                                 |
| `hooks/useMachineConfigUsage.ts`              | React binding for usage store                                                                                                                                                        |
| `hooks/useMachineConfigFavorites.ts`          | Convex-backed favorites + composes usage hook                                                                                                                                        |
| `types/machineConfig.ts`                      | MachineConfigEntry type + helpers                                                                                                                                                    |
| `lib/computeRecommendedMachineConfigs.ts`     | Ranking logic for config recommendations                                                                                                                                             |
| `lib/favoriteDefaults.ts`                     | Favourite default rule: harness, model, blocked check                                                                                                                                |
| `lib/machineConfigScopeKey.ts`                | Machine-scoped scope key helpers                                                                                                                                                     |
| `hooks/useApplyTopFavoriteModels.ts`          | Loads the backend apply-mode plan for the active workspace and applies each reviewed top favourite via `agents.applyTopAgentFavorites`; the backend decides restart vs save-per-role |
| `lib/topFavoriteModels.ts`                    | Apply-result feedback copy (rank order comes from the backend plan)                                                                                                                  |
| `components/ApplyTopFavoriteModelsButton.tsx` | Context-driven "apply top favourites" button (icon / labelled variants)                                                                                                              |
| `hooks/useStartAgentsWithFavorites.ts`        | Start-flow controller: one-shot `agents.getAgentFavoritePlan` check, then prompt/apply/start; owns stale-team and timeout fallbacks                                                  |
| `components/StartWithFavoritesDialog.tsx`     | Confirmation dialog for the start prompt (configure vs change offers; presentational)                                                                                                |

Favouriting a model inserts it at index 0 of that role's favourites, so it is the first row of the
`Favorites` list and the entry the favourite-default and apply-top-favourites flows pick. Index 0 is
the top favourite everywhere in this feature; unfavouriting and the move up/down controls edit the
same stored order.

Start and apply use only the backend's reviewed plans:

- `agents.getAgentFavoritePlan({ mode: 'start' })` returns the start dialog's `configure` and
  `change` offers plus the active assignment token.
- `agents.getAgentFavoritePlan({ mode: 'apply', workspaceId })` returns the Apply Top Favourites
  candidates for that workspace.
- `agents.getAgentFavoritePlan({ mode: 'wake' })` returns offers for the primary-workspace roles a user
  message will start. `MessageInput` checks before each send and saves reviewed favourites with
  `mode: 'start'`.
- Message-wake review is shown only to the workspace machine owner, because the wake starts as the
  room owner. A member who does not own the machine sends with no review.
- `agents.applyTopAgentFavorites` re-validates every reviewed slot against the active team,
  workspace, favourite and saved snapshot before writing anything. The client never recomputes
  eligibility, rank, or the save/restart decision.

The command palette's start-all stays prompt-free: it never calls the plan and only reports the
backend's `startReport`. The two favourite write paths are the only client callers of
`applyTopAgentFavorites`.

If a plan check fails, times out or has no session, the start flow continues with the current configuration. The composer and start controls show a warning through `checkFailure`.

Server favorites API: `services/backend/convex/machineConfigFavorites.ts`

Shared types: `types/machine.ts` (AgentHarness stays shared).

See [chatroom-store-conventions.md](../../../../../../docs/developer/chatroom-store-conventions.md) for the full convention and remaining migration checklist.
