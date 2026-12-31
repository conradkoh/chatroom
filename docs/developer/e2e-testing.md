# E2E Testing

Playwright end-to-end tests for the Next.js + Convex starter app.

## Location & commands

Suite root: `apps/webapp/tests/e2e/`

```bash
# From repo root (full unfiltered suite, downstream plus upstream)
pnpm e2e

# Single spec
cd apps/webapp && pnpm exec playwright test --config=tests/e2e/playwright.config.ts specs/upstream/markdown-editor.spec.ts

# Tagged subsets
cd apps/webapp && pnpm e2e:main        # main flows, every pull request
cd apps/webapp && pnpm e2e:downstream  # full fork suite, nightly and after a merge
cd apps/webapp && pnpm e2e:upstream    # template-owned flows
```

## Folder conventions

| Path                | Purpose                                          |
| ------------------- | ------------------------------------------------ |
| `specs/upstream/`   | Template-owned flows (`@upstream`)               |
| `specs/downstream/` | Fork-specific flows (`@downstream`)              |
| `fixtures/`         | Session fixtures (`auth`, `downstream`, `admin`) |
| `pages/`            | Page objects — extend `BasePage`                 |
| `support/`          | Tags, env, seeding and layout helpers            |

Filter by tag: `--grep @upstream`, `--grep @markdown`, etc.

## Suite structure

- `fixtures/downstream.fixture.ts` creates the anonymous session through `auth.loginAnon`, stores its id in browser storage, and opens `/app`. Each test still gets its own user, but it skips the login page.
- `support/chatroom-seed.ts` shares `readSessionId`, `userSession`, `createChatroom`, `openChatroom`, `documentRows` and `documentRowByLabel` across downstream specs.
- `support/signup-disabled.ts` classifies the `SIGNUP_DISABLED` rejection that the downstream fixture skips on.
- A short viewport or team-shape matrix may run as one `test()` with a `test.step` per case. A long-running matrix splits into one independent `test()` per matrix combination so cases spread across CI workers; each case seeds its own room where the loop previously shared one, and keeps the source test's tags. Read-only steps may share one seeded room; a step that mutates chatroom state creates a fresh room. When the matrix cases stay separate tests, `mainFlowTag` selects one case for `@main`.
- A split repeats the session, room, and seed setup for every case. Suite duration therefore rises even when the longest single test falls. Split a matrix only when one test monopolises a worker or nears its timeout; keep short matrices as steps in one test.
- CI runs four Playwright workers (`workers: process.env.CI ? 4 : undefined`). Keep tests independent, and keep `mode: 'serial'` only for a group that shares state.

## When E2E runs

Playwright never runs in the local hooks, because it needs a live backend. `.husky/pre-push` runs no tests at all for a branch push — the pull request's CI covers it. It runs every workspace's `typecheck` and suites only when the push updates `master` (see [Local gates](../../AGENTS.md#local-gates)).

GitHub Actions owns E2E. `.github/workflows/e2e.yml` runs a pull-request run, a nightly run, a manual `workflow_dispatch` run, and a run on every push to `master`.

- A pull request targeting `master` runs the `@main` tag: the main flows a user performs to get work done. The tag selects the main flows only, so the gate stays fast.
- The nightly run, the manual run, and the push to `master` run the full `@downstream` tag, so detail coverage still gets checked.
- The template repository runs `@upstream` in every case.

A superseded run is cancelled for the same ref, so a pull request that receives several pushes runs only the newest selection. The discovery step skips the job when the selected folder has no spec files.

CI starts the open-source Convex backend in an ephemeral Docker container, deploys this repository's backend functions to it, and enables E2E seeding there. No hosted Convex URL or repository secret is required.

To run either suite locally: `cd apps/webapp && pnpm e2e:main` or `cd apps/webapp && pnpm e2e:downstream`.

## Local Convex URL override

`getConvexUrl()` resolves the backend URL in this order:

1. `process.env.NEXT_PUBLIC_CONVEX_URL`
2. `NEXT_PUBLIC_CONVEX_URL` in `apps/webapp/.env.local`

The Playwright `webServer` inherits the same process environment. Turbo passes `NEXT_PUBLIC_CONVEX_URL` and `PORT` through to the webapp dev task, and `dotenv` keeps an inherited value, so one override reaches the webapp and every seeding spec.

`pnpm dev` can start a local Convex deployment. The deployment records its API port in `services/backend/.convex/local/default/config.json` under `ports.cloud`. The URL is usually `http://127.0.0.1:3210`, and `pnpm dev` prints it.

When `apps/webapp/.env.local` names a different deployment, seeding reaches the wrong backend. The runner now fails first with both URLs, the override, and a link to this section instead of a bare `NOT_AUTHENTICATED`.

Set the override to the local URL before you start Playwright:

```bash
NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 pnpm e2e
```

The webapp and the seeding client must use the same deployment. Restart `pnpm dev` after you change `apps/webapp/.env.local`. CI sets `NEXT_PUBLIC_CONVEX_URL` already, so this step applies to local runs only.

## Builtin agent sidebar regression

`specs/downstream/agent-sidebar.spec.ts` exercises the authenticated chatroom route for separate Duo, Solo, and Trio rooms. It reads each room's real team structure and status APIs, then checks every declared role appears exactly once. The permanent roles form one team-ordered list, and the ephemeral roles sit behind a single disclosure in class order. Each role has an offline label, its class glyph, and no saved workspace configuration, machine, or launch request. It also reloads the room and rechecks its persisted assignment. Readiness waits target the Welcome heading, Setup Workspace dialog, and actual role rows. The test does not wait for `networkidle`.

Run the focused Chromium cases with:

```bash
pnpm --dir apps/webapp exec playwright test --config=tests/e2e/playwright.config.ts specs/downstream/agent-sidebar.spec.ts --project=chromium
```

The E2E workflow runs this spec in a disposable self-hosted Convex deployment. The `trio` case of this spec runs in the pull-request `@main` gate. The `duo` and `solo` cases run in the nightly `@downstream` suite.

For a local run, the backend reached by `getConvexUrl()` must match `NEXT_PUBLIC_CONVEX_URL` used by the webapp. See [Local Convex URL override](#local-convex-url-override) when the two disagree. Anonymous signup must be allowed by that local backend. If signup is disabled, set `E2E_SEEDING_ENABLED` only on a disposable test deployment; never enable it on production. A local Convex instance advertising a loopback `http` origin (for example `pnpm local`) allows anonymous login without `E2E_SEEDING_ENABLED`; hosted dev still needs it. Admin specs still require `E2E_SEEDING_ENABLED` on every deployment, because the promote mutation is gated by it. The focused sidebar test itself does not need seeding because it uses anonymous authentication and creates its own room. Keep the browser and backend isolated from an existing development session when using the disposable Docker recipe in [the E2E workflow](../../.github/workflows/e2e.yml).

`e2e:main` fails when no test carries `@main`, so a fork with downstream specs must tag at least one main flow. Add the tag to the test you want the pull-request gate to run. A repository with no downstream specs never reaches the gate, because the discovery step skips the job. `e2e:upstream` and `e2e:downstream` keep `--pass-with-no-tests`.

`pnpm e2e` remains the explicit full, unfiltered suite for manual compatibility checks on any checkout.

## Reusability

This suite is designed to be reusable across downstream projects. Upstream specs define the template regression baseline, and downstream specs hold fork-specific flows. Repository-aware suite selection keeps pull-request CI focused on the owning repository's tests.

## Full detail

See [apps/webapp/tests/e2e/README.md](../../apps/webapp/tests/e2e/README.md) for prerequisites, admin seeding, page-object patterns, and troubleshooting.
