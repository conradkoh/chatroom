# Development Guidelines

A quick reference for working with the Next.js + Convex monorepo.

---

## Architecture

- **apps/webapp** — Next.js frontend application
  - `src/application/` — App-specific frontend code (see [README](apps/webapp/src/application/README.md))
- **services/backend** — Convex backend
  - `application/` — App-specific backend code (see [README](services/backend/application/README.md))
- **docs** — Project documentation
  - `application/` — App-specific documentation (see [README](docs/application/README.md))

### Memory (OKF)

Agent memory is stored as an [Open Knowledge Format (OKF)](https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf) bundle in **`memory/`**.

- **Bundle root:** [memory/index.md](memory/index.md)
- **Taxonomy (folders &amp; document types):** [memory/architecture/okf-document-taxonomy.md](memory/architecture/okf-document-taxonomy.md)
- **What is OKF?:** [memory/development/what-is-okf.md](memory/development/what-is-okf.md)

Allowed folders: `architecture`, `product`, `testing`, `development`.  
Allowed document types (`type` frontmatter): `decision-log`, `best-practice`, `guide`, `tech-debt`.

---

## Frontend (apps/webapp)

### Theming & Dark Mode

Use semantic, theme-aware colors — never hard-coded light-only values.

See **[docs/application/design/theme.md](docs/application/design/theme.md)** — the source of truth for color tokens, dark-mode variants, and testing guidance.

### UI Components & Icons

- **Components**: ShadCN UI with **Base UI** backend (`base-vega` style in `apps/webapp/components.json`)
- **Primitives**: `@base-ui/react` (not Radix UI)
- **Icons**: lucide-react, react-icons
- **Feedback**: no toasts, snackbars, or popups; see [docs/application/design/theme.md](docs/application/design/theme.md) (Components → Feedback & Notifications)

**Add a new ShadCN component:**

```bash
cd apps/webapp && npx shadcn@latest add <component-name>
```

**Migrating from Radix-based shadcn (downstream forks):**

See **[docs/developer/shadcn-base-ui-migration.md](docs/developer/shadcn-base-ui-migration.md)** — strategy, API changes (`asChild` removal, data-attribute selectors), and a playbook for older apps.

### Next.js App Router

The `params` prop is a Promise — must await it:

```tsx
export default async function MyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <div>{id}</div>;
}
```

### Reactive local state (Legend State)

For **real-time local stores** and coordination that would otherwise use `useEffect` to sync Convex data into `useState`, use [Legend State signals](docs/developer/legend-state-signals.md) (`observable` / `computed` / `useObserve`) — keep Convex as server SSOT and `useEffect` for DOM/timers only.

### Authentication (Frontend)

Use session-aware hooks from convex-helpers:

```tsx
import { useSessionQuery, useSessionMutation } from 'convex-helpers/react/sessions';

const data = useSessionQuery(api.my.query);
const mutate = useSessionMutation(api.my.mutation);
```

---

## Backend (services/backend)

### Authentication

All authenticated Convex functions require `SessionIdArg`:

```ts
import { SessionIdArg } from 'convex-helpers/server/sessions';

export const myQuery = query({
  args: { ...SessionIdArg /* other args */ },
  handler: async (ctx, args) => {
    // Authenticated
  },
});
```

### Feature Flags

Configured in `services/backend/config/featureFlags.ts`.

When adding flags:

- Use safe defaults (off/false)
- Keep reads centralized and typed
- Plan migration path for removal

---

## Core Principles

### Code Approach

**Size of changes**: For complex work, prefer incremental changes or create new code and migrate. Large migrations need a plan — verify as you go.

**Performance**: Use indexes for large volume lookups or ordered columns. In Convex, computations run in the DB — n+1 queries are often fine.

**Naming**: Function names should match their actions. Mutations: `create`, `write`, `update`. Queries: `get`, `list`, `fetch`. No mutations in "get" methods.

### DAFT Abstraction Principles

- **Dimensionality**: High-dimension problems (UI layer) can't be solved by abstraction alone
- **Atomicity**: One responsibility per abstraction
- **Friction**: Good defaults with few props beat many mandatory props
- **Testing**: Simple functions are easier to test than complex classes

### Error handling

- Backend throws expected failures with `appError(code, message, details?)` from `services/backend/modules/errors/appError.ts` — never `new ConvexError` (lint-enforced); plain `Error` only for invariants.
- Codes come from `@workspace/shared/domain/errors`, are additive only, and UI branches on `code` — never on message text.
- Messages are static and user-safe; `details` is flat and non-sensitive (`ConvexError.data` is public, even in production).
- Frontend shows errors via `describeError()` from `@/lib/errors` — never `error.message`. Mutations and actions fail inline (`role="alert"`); render failures go to boundaries; no toasts.
- Boundaries live at `app/global-error.tsx`, the root-layout provider/navigation/banner `ErrorBoundary`s, `app/error.tsx`, the admin and system-admin `error.tsx`, and `app/not-found.tsx` — add new ones only per the doc.

Full reference: [docs/developer/error-handling.md](docs/developer/error-handling.md). Agent skill: [.claude/skills/error-handling/SKILL.md](.claude/skills/error-handling/SKILL.md) — auto-discovered by Claude Code and OpenCode; other agents should read it before touching error handling.

---

## Common Tasks

### Running the Project

```bash
# Start dev: pushes Convex code, runs pending migrations, starts the watcher and the webapp
pnpm dev

# Run initial setup
pnpm setup
```

`pnpm dev` starts the backend dev wrapper (`services/backend` → `scripts/start-convex-dev.ts`) alongside the webapp. The wrapper resolves the development deployment from the process environment first, then `services/backend/.env.local`, and then:

1. **Refuses to start** when `CONVEX_DEPLOYMENT` selects a `prod:` deployment (dev never runs against production), or when `CONVEX_DEPLOY_KEY` is set in the process environment or in `services/backend/.env.local`. It prints the reason, exits non-zero, and starts nothing.
2. Runs `convex dev --once` to push the code. If the push fails, it skips migrations with a warning and still starts the watcher.
3. Starts the `convex dev` watcher.
4. Runs pending migrations against that same deployment in the background, once the deployment accepts `convex run` (bounded wait of 120 seconds). It prints the migration plan and the result. A failed migration prints a warning naming the migration and the target; the watcher keeps running. For a local deployment the wait probes the target URL (`CONVEX_URL`), or else `ports.cloud` in `services/backend/.convex/local/default/config.json`; if neither is known, migrations are skipped with a warning and nothing is run.

These cases skip migrations and still start the watcher:

- **Unconfigured** (no development deployment yet): `convex dev` runs its normal setup, and migrations are skipped with a message.
- **`SKIP_DEV_MIGRATIONS=1`**: migrations are skipped for that run only.

### Database migrations

`pnpm dev` runs pending Convex data migrations for you, against the development deployment it uses (see [Running the Project](#running-the-project)). After pulling schema changes, start `pnpm dev` and let it run them.

Use `pnpm migrate` as a manual one-off runner: to re-run migrations after a failure reported by `pnpm dev`, or to run them without restarting the dev server. For a local deployment, run it while `pnpm dev` is already running.

```bash
# From repo root — targets the same deployment `convex dev` uses
pnpm migrate
```

- Uses `scripts/migrate-lib.ts` → `migrations:runAll`.
- Targets the development deployment in `services/backend/.env.local` (local or hosted) when `CONVEX_DEPLOY_KEY` is unset. Targets production (`--prod`) when `CONVEX_DEPLOY_KEY` is set in the process environment (CI only). Refuses to run when `CONVEX_DEPLOY_KEY` is set only in `services/backend/.env.local`. The first printed line, `🎯 Migration target: …`, shows which one ran.
- Exits non-zero when a migration fails.
- Idempotent — safe to re-run.

### Local gates

| Gate                                                                                    | Runs                                                                                                                                                                        |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commit — `.husky/pre-commit`                                                            | Upstream modification guard; Convex codegen when staged codegen inputs change and staging generated bindings; `lint-staged`; local `fallow audit` when Fallow is installed. |
| Push — `.husky/pre-push`                                                                | `pnpm run typecheck` on every push.                                                                                                                                         |
| Pull request to `master` — `.github/workflows/ci.yml`                                   | Lint, typecheck, Convex codegen staleness check, all workspace test suites (`pnpm test`), and script tests (`pnpm test:scripts`).                                           |
| Pull request to `master` — `.github/workflows/e2e.yml`                                  | Repository-owned E2E suite: `@upstream` in the template repository, `@downstream` in forks; skips execution if the selected suite has no specs.                             |
| Matching-path push to `master` or manual dispatch — `.github/workflows/deploy-prod.yml` | Workspace and script tests when present, before backend deployment. Push paths include `scripts/**` and exclude docs-only changes.                                          |

Convex codegen runs at commit time only when staged files change codegen inputs. The container path isolates each run in its own Compose project and keeps the codegen image between runs. Every step has a timeout; a hook timeout prints one warning and does not block the commit. Set `CONVEX_CODEGEN_SKIP=1` to skip the run. CI runs codegen with `--strict`, without the hook timeout, and fails the pull request when codegen cannot run or when `services/backend/convex/_generated` is stale. See [docs/developer/convex-codegen-container.md](docs/developer/convex-codegen-container.md).

Tests and E2E run in CI; neither local hook runs them. See [E2E testing conventions](docs/developer/e2e-testing.md) for suite ownership and manual commands.

### Testing

```bash
# Run all tests
pnpm test

# Watch mode
pnpm test:watch
```

For Playwright commands and upstream/downstream spec ownership, see [E2E testing conventions](docs/developer/e2e-testing.md). For hook and CI responsibilities, see [Local gates](#local-gates).

### Type Checking & Linting

```bash
# Type check both apps
pnpm typecheck

# Lint with fixes
pnpm lint:fix

# Format code
pnpm format:fix
```

### Turbo Commands

```bash
# Run a target on specific project
turbo run dev --filter=webapp
turbo run typecheck --filter=backend

# Run many targets
turbo run test --filter=webapp --filter=backend
```

---

## Project Structure

```
next-convex-starter-app/
├── apps/webapp/           # Next.js frontend
│   └── src/application/   # App-specific frontend code
├── services/backend/      # Convex backend
│   └── application/       # App-specific backend code
├── docs/                  # Documentation
│   └── application/       # App-specific documentation
├── memory/                # OKF agent memory bundle
│   ├── architecture/
│   ├── product/
│   ├── testing/
│   └── development/
└── scripts/               # Utility scripts
```
