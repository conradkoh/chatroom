# Local web client (v2 daemon)

React SPA served by `local-web/server/` — embedded daemon UI.

## Stack

- Vite + React 19
- shadcn (Base UI) + Tailwind v4
- TanStack React Query
- Socket.IO client (see `ERROR_CONVENTIONS.md`)

## Modules

| Module       | Path                           | Status                                                                         |
| ------------ | ------------------------------ | ------------------------------------------------------------------------------ |
| Logs         | `client/modules/logs/`         | Implemented — thin page wiring to `components/logs/`                           |
| Event Stream | `client/modules/event-stream/` | Implemented — thin page wiring to `components/event-stream/`                   |
| AI Gateway   | `client/modules/ai-gateway/`   | Implemented — AI Gateway app slice; public entry `modules/ai-gateway/index.ts` |

AI Gateway model cards show `chatroom-local-ai-gateway/<baseModel>` and precedence saves stay keyed by `<baseModel>`.

The shell imports only `AIGatewayPage` and public view types from `client/modules/ai-gateway/index.ts`. Socket responses and push events are parsed with the Zod schemas in `client/modules/ai-gateway/schemas.ts` before the UI uses them. This `schemas.ts` file keeps the client view types and Zod schemas together instead of a separate `types.ts` file; it is the accepted file-layout deviation from the design.

## Apps URL contract

- App tabs are `?tab=logs`, `?tab=event-stream`, and `?tab=ai-gateway`.
- An absent or unknown `tab` maps to `logs`.
- App selection uses `history.pushState`; browser back and forward restore the app from `window.location.search`.
- Filter changes use `history.replaceState` and preserve `chatroomId` and unrelated query params.
- `useAppUrl` exposes `activeTab` and `setActiveTab`; selecting the active app adds no history entry.
- The local-web shell binds no keyboard shortcut. The AI Gateway app stays reachable from the nav link and at `?tab=ai-gateway`. The main webapp command palette command `Machine: Manage AI Gateway` opens `?tab=ai-gateway` on the daemon host. Heading focus applies only after the user deletes the last connection.

## AI Gateway states, key checks, rotations, and traffic

- The AI Gateway is off until the first connection is saved. A snapshot with `gateway.state === 'ready'` and `enabled === false` shows the `AI Gateway is off` empty state with one `Add connection` action. That state hides the gateway banner, traffic, key rotations, connections, model precedence, failover events, and model query.
- Saving the first connection sets `enabled: true` live; deleting the last connection sets `enabled: false` live. Disabling connections keeps `enabled: true` while any connection exists. The delete dialog explains the last-connection consequence.
- When ready and enabled, the page shows `Gateway traffic`, `Key rotations`, connections, model precedence, `Recent traffic`, and `Recent failover events`. `Key rotations` shows a `{total} total` counter and a newest-first `Recent key rotations` list bounded to 100 rows; the client subscribes to `aiGateway.keyRotation` with payload `{ total, event }`, updates the total, prepends the event, drops duplicate ids, and caps `recent` at 100. Rotations and their coalesced screen-reader announcements use a live region separate from traffic; cached rotations stay hidden in loading, error, stopped, and disabled states and show again on re-enable in the same daemon run.
- Every saved connection row, enabled or disabled, has a `Check key` action that calls `aiGateway.connection.checkKey`. Pending state locks only that row, hides its old result, and clears on completion; final results render `Valid`, `Invalid key`, `Rate limited or exhausted`, or `Could not verify` with last-checked time, sanitized reason, and optional HTTP status. The client subscribes to `aiGateway.keyCheck` with payload `{ connectionId, check }`; `null` clears the result, pushes for absent connections are ignored, and replace-key and delete success clear cached `keyChecks`. Results are volatile for the current daemon run.
- Precedence cards refresh live from `aiGateway.configChanged` after automatic key bumps. A changed order shows `Order updated automatically`, highlights the moved row, and announces the update in the card's live region; manual drag or keyboard reorder clears that feedback and saves the full order immediately.
- Each configured model card shows an `Apply to all` action. Unconfigured cards hide it, and loading, models error, empty catalog, filter no-match, and page disabled, stopped, or error states keep their existing rendering with no action. A catalog warning with loaded models keeps cards and the action available. The action is disabled with exact helper copy in this order: `Apply in progress.`, `Unavailable while this model saves.`, `Fix the save error on this model first.`, `No other models to update.`, `All other models already match.`
- Apply to all targets every other base model in the loaded `aiGateway.models.list` catalog, including unconfigured models, and ignores the text filter. A non-empty filter with visible cards shows `Showing {visible} of {total} models. Apply to all includes every model in the catalog.` The action copies the source card's saved connection order exactly, including disabled connections, removes connections absent from the source order, skips targets that already match, and leaves the source unchanged.
- Clicking `Apply to all` opens a confirmation dialog that names the source model and shows changed, overwritten, newly configured, and skipped counts. Cancel, Escape, outside click, and the close button cancel with no change and restore focus to the source action. While pending, the dialog stays open with disabled Cancel and `Applying…`, all `Apply to all` actions show `Apply in progress.`, and per-model move, drag, remove, add, and error Retry controls stay disabled.
- Confirming calls the atomic `aiGateway.precedence.apply` event once with `{ sourceBaseModel, sourceConnectionIds, targetBaseModels }`; the client never loops `aiGateway.precedence.set`. On success the mutation updates every returned `updatedBaseModels` entry in the models cache, target cards update live without reload, the panel shows `Applied precedence from {sourceModel} to {count}.` for 4000ms, and each changed target card mounted when the apply notice arrives shows `Precedence applied from {sourceModel}` without a live region for 3000ms. Target cards that mount with the notice already active, such as targets hidden by the filter and shown within the 4000ms notice window, show their new order with no applied feedback. Target cards show this apply feedback instead of `Order updated automatically`; automatic bumps still show their existing feedback after apply completes.
- On failure the dialog closes, cards and the models cache keep their previous orders, and the panel shows an alert `Could not apply precedence from {sourceModel}. {message}` with `Retry`, which runs the same stored plan again. Apply changes only precedence and pin invalidation on the server; it makes no traffic, failover, key rotation, key check, connection status, cooldown, enabled state, key, label, or routing changes.
- The client subscribes to `aiGateway.traffic` with payload `{ summary, entry }`. The snapshot hook replaces the summary and prepends the entry, drops duplicate ids, and caps `recent` at 100. The page hides traffic in loading, error, stopped, and disabled states; cached traffic shows again on re-enable in the same daemon run and is replaced on snapshot refetch after restart.
- Traffic and rotation rows render only contract fields: local time, base model id, masked session label, outcome, ordered connection attempts, optional failure kind, optional HTTP status, latency, and rotation fields. They never render keys, tokens, headers, prompts, request or response bodies, or raw session ids.

## Components

| Area               | Path                                            |
| ------------------ | ----------------------------------------------- |
| Layout             | `client/components/layout/`                     |
| Logs               | `client/components/logs/`                       |
| LogFiltersBar      | `client/components/logs/LogFiltersBar.tsx`      |
| LogDetailPanel     | `client/components/logs/LogDetailPanel.tsx`     |
| LogDimensionBadges | `client/components/logs/LogDimensionBadges.tsx` |
| AI Gateway         | `client/modules/ai-gateway/components/`         |
| UI                 | `client/components/ui/`                         |

## Build

```bash
cd packages/cli && bun run build:local-web
```

Output: `client/build/` — served as static assets by the daemon HTTP server.

## Dev

Run `bun run build:local-web` after UI changes; the daemon serves the built bundle from `client/build/`.
