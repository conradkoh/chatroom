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
- The local-web shell binds `Cmd+Shift+P` on macOS and `Ctrl+Shift+P` elsewhere to `?tab=ai-gateway`. The shortcut works from any local-web app or input and focuses the AI Gateway heading after a tab change. When the snapshot is still loading, focus moves to the heading when it mounts. On the AI Gateway app it prevents the browser default and makes no state or history change. The AI Gateway nav link carries a platform `title` and `aria-keyshortcuts`; it has no visible shortcut badge. The webapp command palette keeps its own `Cmd+Shift+P` shortcut and does not change.

## AI Gateway states, key checks, rotations, and traffic

- The AI Gateway is off until the first connection is saved. A snapshot with `gateway.state === 'ready'` and `enabled === false` shows the `AI Gateway is off` empty state with one `Add connection` action. That state hides the gateway banner, traffic, key rotations, connections, model precedence, failover events, and model query.
- Saving the first connection sets `enabled: true` live; deleting the last connection sets `enabled: false` live. Disabling connections keeps `enabled: true` while any connection exists. The delete dialog explains the last-connection consequence.
- When ready and enabled, the page shows `Gateway traffic`, `Key rotations`, connections, model precedence, `Recent traffic`, and `Recent failover events`. `Key rotations` shows a `{total} total` counter and a newest-first `Recent key rotations` list bounded to 100 rows; the client subscribes to `aiGateway.keyRotation` with payload `{ total, event }`, updates the total, prepends the event, drops duplicate ids, and caps `recent` at 100. Rotations and their coalesced screen-reader announcements use a live region separate from traffic; cached rotations stay hidden in loading, error, stopped, and disabled states and show again on re-enable in the same daemon run.
- Every saved connection row, enabled or disabled, has a `Check key` action that calls `aiGateway.connection.checkKey`. Pending state locks only that row, hides its old result, and clears on completion; final results render `Valid`, `Invalid key`, `Rate limited or exhausted`, or `Could not verify` with last-checked time, sanitized reason, and optional HTTP status. The client subscribes to `aiGateway.keyCheck` with payload `{ connectionId, check }`; `null` clears the result, pushes for absent connections are ignored, and replace-key and delete success clear cached `keyChecks`. Results are volatile for the current daemon run.
- Precedence cards refresh live from `aiGateway.configChanged` after automatic key bumps. A changed order shows `Order updated automatically`, highlights the moved row, and announces the update in the card's live region; manual drag or keyboard reorder clears that feedback and saves the full order immediately.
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
