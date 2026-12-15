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

The shell imports only `AiGatewayPage` and public view types from `client/modules/ai-gateway/index.ts`. Socket responses and push events are parsed with the Zod schemas in `client/modules/ai-gateway/schemas.ts` before the UI uses them. This `schemas.ts` file keeps the client view types and Zod schemas together instead of a separate `types.ts` file; it is the accepted file-layout deviation from the design.

## Apps URL contract

- App tabs are `?tab=logs`, `?tab=event-stream`, and `?tab=ai-gateway`.
- An absent or unknown `tab` maps to `logs`.
- App selection uses `history.pushState`; browser back and forward restore the app from `window.location.search`.
- Filter changes use `history.replaceState` and preserve `chatroomId` and unrelated query params.
- `useAppUrl` exposes `activeTab` and `setActiveTab`; selecting the active app adds no history entry.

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
