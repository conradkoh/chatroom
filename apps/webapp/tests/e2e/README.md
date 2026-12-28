# End-to-End (E2E) Tests

Playwright-based end-to-end tests for the Next.js + Convex starter app.

## How to Run

```bash
# From repo root (runs webapp e2e via turbo)
pnpm e2e

# Or directly from the webapp package
cd apps/webapp && pnpm e2e
```

## When E2E runs

Playwright never runs in the local hooks, because it needs a live backend. `.husky/pre-push` runs no tests at all for a branch push, because the pull request's CI covers it. It runs every workspace's `typecheck` and suites only when the push updates `master` (see [Local gates](../../AGENTS.md#local-gates)).

GitHub Actions owns E2E. `.github/workflows/e2e.yml` runs a pull-request run, a nightly run, a manual `workflow_dispatch` run, and a run on every push to `master`.

- A pull request targeting `master` runs the `@main` tag: the main flows a user performs to get work done.
- The nightly run, the manual run, and the push to `master` run the full `@downstream` tag.
- The template repository runs `@upstream` in every case.

CI starts the open-source Convex backend in an ephemeral Docker container, deploys this repository's backend functions to it, and enables E2E seeding there. No hosted Convex URL or repository secret is required.

Convenience scripts (values match `support/tags.ts`):

```bash
cd apps/webapp && pnpm e2e:main
cd apps/webapp && pnpm e2e:downstream
cd apps/webapp && pnpm e2e:upstream
```

Repository ownership detection is covered by `scripts/template-repo.spec.ts`.

## Prerequisites

- `apps/webapp/.env.local` must exist with a valid `NEXT_PUBLIC_CONVEX_URL` for local runs; CI supplies its self-hosted URL automatically
- The Convex dev deployment must be reachable from the dev server
- Playwright browsers installed (`npx playwright install` if needed)
- **For anonymous login on a hosted dev deployment and for admin specs:** `E2E_SEEDING_ENABLED` must be set on the Convex deployment (see [E2E Admin Seeding](#e2e-admin-seeding) below). Without it, `auth.loginAnon` rejects with `SIGNUP_DISABLED` and every `authenticatedPage` spec is skipped with that reason.
- A local Convex instance advertising a loopback `http` origin (for example `pnpm local`) allows anonymous login without `E2E_SEEDING_ENABLED`; hosted dev still needs it. Admin specs still require `E2E_SEEDING_ENABLED` on every deployment, because the promote mutation is gated by it.

### Local Convex URL override

`pnpm dev` can run a local Convex deployment on `http://127.0.0.1:3210`. The runner reads `NEXT_PUBLIC_CONVEX_URL` from the process environment first, then from `apps/webapp/.env.local`.

When `apps/webapp/.env.local` names a hosted deployment, set the override on the test run:

```bash
NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 pnpm e2e
```

The webapp and the seeding client must use the same deployment. Read the local URL from `services/backend/.convex/local/default/config.json` (`ports.cloud`) or from the `pnpm dev` output. Restart `pnpm dev` after you change `apps/webapp/.env.local`. See [Local Convex URL override](../../../../docs/developer/e2e-testing.md#local-convex-url-override) for the full explanation.

### Port configuration

`pnpm run setup` assigns a random `PORT` (49152–65535, IANA ephemeral range) to `apps/webapp/.env.local` on first run if not already set.
E2e tests resolve port in order: `process.env.PORT` (if set) → `.env.local` `PORT` → `3000`.
Do not assume `localhost:3000`.

## Folder Structure

```
tests/e2e/
  README.md
  playwright.config.ts
  tsconfig.json
  fixtures/
    auth.fixture.ts        # upstream authenticatedPage fixture (anonymous login page)
    downstream.fixture.ts  # downstream authenticatedPage fixture (backend session seed)
    admin.fixture.ts       # systemAdminPage fixture (anonymous login + promote + verify)
  support/
    tags.ts                # TAG_MAIN / TAG_UPSTREAM / TAG_DOWNSTREAM / TAG_AUTH / TAG_NAV / TAG_ADMIN / TAG_MARKDOWN
    upstream-flows.ts      # registry of upstream-owned routes (regression baseline)
    env.ts                 # shared .env.local reader
    convex-client.ts       # ConvexHttpClient wrapper (promoteSessionToSystemAdmin)
    chatroom-seed.ts       # shared session, chatroom and document-row helpers
    seed-guard.ts          # fail-fast guard when E2E_SEEDING_ENABLED is missing
    setup-checklist.ts     # dismisses the first-run setup checklist when shown
    signup-disabled.ts     # SIGNUP_DISABLED rejection classifier for the downstream fixture
    wizard-layout.ts       # shared wizard viewport list and footer-pinned assertion
    wizard-seed.ts         # machine and daemon seeds for the wizard specs
  pages/
    base.page.ts           # shared BasePage (do not modify)
    home.page.ts           # public landing page
    login.page.ts          # /login
    app-dashboard.page.ts  # /app
    profile.page.ts        # /app/profile
    admin-dashboard.page.ts      # /app/system-admin
    admin-users.page.ts          # /app/admin/users
    admin-google-auth.page.ts    # /app/system-admin/google-auth
    markdown-editor.page.ts      # /test/markdown-editor
  specs/
    upstream/              # template-owned flows (tagged @upstream)
      markdown-editor.spec.ts    # /test/markdown-editor
    downstream/            # fork-specific flows (tagged @downstream)
```

## Upstream vs Downstream Ownership

- **Upstream** specs (`specs/upstream/`) cover flows owned by the `next-convex-starter-app` template. They mirror the intent of the git `upstream` remote and the `check-upstream-modifications` script: downstream forks must not modify them unless contributing back.
- **Downstream** specs (`specs/downstream/`) are for fork-specific flows. See `specs/downstream/README.md` for conventions.

## Tagging & Filtering

Specs are tagged with Playwright native tags on `test.describe`:

```typescript
test.describe('Home Page', { tag: [TAG_UPSTREAM, TAG_NAV] }, () => {
  // ...
});
```

Filter with `--grep`:

```bash
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts --grep @main
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts --grep @downstream
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts --grep @upstream
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts --grep @admin
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts --grep @markdown
```

`TAG_MAIN` (`@main`) — the main flows every pull request must guard. Put it on the test, beside the describe tag, so a matrix loop keeps only its selected case in the gate. A fork with downstream specs must tag at least one test `@main`, because `pnpm e2e:main` fails when the tag selects no test:

```typescript
test('opens the viewer and copies the citation', { tag: [TAG_MAIN] }, async ({ page }) => {
  // ...
});

for (const viewport of WIZARD_VIEWPORTS) {
  test(
    'footer is visible without scrolling',
    { tag: mainFlowTag(viewport.name === 'mobile') },
    async () => {
      // ...
    }
  );
}
```

`TAG_MARKDOWN` (`@markdown`) — markdown editor/viewer demo flows.

## Matrix Tests and Steps

Run one behavior at several viewports or team shapes as one `test()` with a `test.step` per case. The helper functions stay at file scope. Use a fresh chatroom for a step that mutates chatroom state; read-only steps can share the room seeded once before the loop.

```typescript
test('keeps the footer pinned', async ({ authenticatedPage: page }) => {
  const sessionId = await readSessionId(page);
  await seedConnectedMachine(new ConvexHttpClient(getConvexUrl()), sessionId);

  for (const viewport of WIZARD_VIEWPORTS) {
    await test.step(viewport.name, async () => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto('/app?create=true');
      // assertions for this viewport
    });
  }
});
```

When the cases stay separate tests in a loop, tag one case with `mainFlowTag(isMain)` so the pull-request `@main` gate runs one viewport. A merged test tagged `TAG_MAIN` runs all of its steps in the gate.

Tests are independent on CI and run on four Playwright workers. Keep `test.describe.configure({ mode: 'serial' })` only for tests that share state within the group.

## `support/upstream-flows.ts` Registry

`UPSTREAM_FLOWS` is the canonical registry of upstream-owned routes. These specs form the **regression baseline for the base UI migration** — they must stay green during UI changes.

## Page Object Pattern

- Extend `BasePage`.
- **All page objects must wait for specific UI signals (visible headings/content), not `networkidle`.** Convex keeps the WebSocket connection active, so `waitForLoad()`/`networkidle` never settles on pages backed by Convex. Override `navigate()` and wait for the content that proves the page actually rendered.
- Be careful with signals that appear during skeleton/loading states (e.g. the admin google-auth `h1` renders during loading too). Wait for a **loaded-only** signal (e.g. `Google Authentication Control` card title, or a real user-list row rather than a skeleton).
- `BasePage.waitForLoad()` (networkidle) still exists on the base class but must not be used — it is deprecated for this suite.

## E2E Admin Seeding

Admin specs promote the anonymous test user to `system_admin` via a dev-only, env-gated Convex mutation (`services/backend/convex/e2e.ts`). The gate is the deployment env var `E2E_SEEDING_ENABLED`.

For local runs, perform this setup once on the deployment matching `NEXT_PUBLIC_CONVEX_URL` in `apps/webapp/.env.local`:

```bash
cd services/backend && npx convex env set E2E_SEEDING_ENABLED true
```

- **Never set `E2E_SEEDING_ENABLED` on production deployments** — local/dev only.
- GitHub Actions sets `E2E_SEEDING_ENABLED` on its ephemeral self-hosted Convex deployment automatically.
- The mutation is safe by default: when the env var is missing it throws `FORBIDDEN`.
- If the env var is missing, the `systemAdminPage` fixture fails fast with actionable setup instructions (`support/seed-guard.ts`).

## Shared Helpers

`support/chatroom-seed.ts` holds the setup most downstream specs need:

- `readSessionId(page)` reads the session id the authenticated-page fixture stored in browser storage.
- `userSession(page)` returns the session id from browser storage plus a Convex client for that user.
- `createChatroom(page, teamStructureId?, options?)` creates a chatroom owned by the test's session. Pass `dismissTrioMigrationPrompt: true` when the test expects the setup checklist to be the only first-run dialog.
- `openChatroom(page, chatroomId)` navigates to the chatroom and dismisses the setup checklist when shown.
- `documentRows(page)` and `documentRowByLabel(page, label)` select document timeline rows.

Use these helpers instead of repeating `api.chatrooms.create`, the checklist dismissal, or the document-row selector.

## Auth & Admin Fixtures

`fixtures/downstream.fixture.ts` is the default fixture for downstream specs. Its `authenticatedPage` creates the anonymous session through the backend (`auth.loginAnon`), writes the session id to browser storage, and opens `/app`. A test still gets its own user, but skips the login page. It skips the test when `auth.loginAnon` rejects with `SIGNUP_DISABLED`, using `support/signup-disabled.ts` and the skip reason from `fixtures/auth.fixture.ts`:

```typescript
import { test } from '../../fixtures/downstream.fixture';

test('shows dashboard when authenticated', async ({ authenticatedPage }) => {
  // authenticatedPage is already logged in
});
```

`fixtures/auth.fixture.ts` drives the `/login` page instead. The upstream specs use it because they cover the login flow itself:

```typescript
import { test } from '../../fixtures/auth.fixture';

test('shows dashboard when authenticated', async ({ authenticatedPage }) => {
  // authenticatedPage is already logged in
});
```

`fixtures/admin.fixture.ts` provides `systemAdminPage` — anonymous login, promotion to `system_admin` (via the seeding mutation), and a page reload. It also verifies that `/app/system-admin` shows the `Admin Dashboard` heading before the test body runs:

```typescript
import { test } from '../../fixtures/admin.fixture';

test('shows the admin dashboard', async ({ systemAdminPage }) => {
  // systemAdminPage is authenticated as a system admin
});
```

## Excluded Pages

`/test/markdown-editor` is covered by e2e, because it demos a template-owned reusable component.

Some `/test/*` and `/dev/*` harness routes are also covered: `timeline-handoff-collapse`, `timeline-handoff-timing`, `mobile-picker-harness`, `sketch-canvas-harness`, and `standing-instructions-release-harness`. A harness route exists only for a component the real app cannot reach from a test: a fixed fixture set, a simulated keyboard inset, or canvas pixels. Test a flow the real app can drive against the real route.

Other `/test/*` demo pages remain excluded from e2e coverage. Login code (`/login/code`) and account recovery (`/recover`) flows are also excluded for now.

## Standing Policy

New UI features/changes must add matching e2e tests in the appropriate folder:

- Template flows → `specs/upstream/` (tagged `@upstream`)
- Fork-specific flows → `specs/downstream/` (tagged `@downstream`)

Add `TAG_MAIN` when the new flow is one a user must complete to get work done.

## Troubleshooting

- **`NOT_AUTHENTICATED` or `Session has no user` in a seeding spec:** the seeding client and the webapp reached different deployments. Set `NEXT_PUBLIC_CONVEX_URL` to the URL `pnpm dev` prints, then restart the dev server and the test run. See [Local Convex URL override](#local-convex-url-override).
- **Port mismatch / connection refused:** Verify `PORT` in `apps/webapp/.env.local` matches the running dev server. Unset a conflicting shell `PORT` (`unset PORT`). Kill stale `next dev` processes before re-running e2e. Check Playwright startup log: `[e2e] Using port …`.
- **Auth tests fail mysteriously with `reuseExistingServer: true`:** you may have `pnpm dev` running from `apps/webapp` only (Next.js without Convex). Kill it and either let Playwright start the server, or run `pnpm dev` from **repo root**.
- **Cold start:** the turbo dev server may take up to 120s to start both webapp and Convex (the `webServer` timeout is set to 120_000ms).
