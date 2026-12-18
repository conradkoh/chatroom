# Next.js and Convex Upgrade: Next.js 16.3.0 → 16.5.3, Convex 1.45.0 → 1.52.0

## Overview

This record covers the upgrade to `next` 16.5.3 and `convex` 1.52.0. These were the latest published versions at 2026-12-17T23:32:40Z.

| Package                     | Previous | New               |
| --------------------------- | -------- | ----------------- |
| `next`                      | 16.3.0   | 16.5.3            |
| `@next/mdx`                 | 16.3.0   | 16.5.3            |
| `eslint-config-next`        | 16.3.0   | 16.5.3            |
| `convex`                    | ^1.45.0  | 1.52.0            |
| `convex-helpers`            | 0.1.120  | 0.1.140           |
| `convex-test`               | 0.0.54   | 0.0.76            |
| `@convex-dev/aggregate`     | 0.2.2    | 0.2.2 (unchanged) |
| `@convex-dev/migrations`    | 0.3.5    | 0.3.5 (unchanged) |
| `@convex-dev/eslint-plugin` | 2.0.0    | 2.0.0 (unchanged) |

`next`, `@next/mdx`, `eslint-config-next` and `convex` use exact versions in each manifest. `convex-helpers` keeps the declared range `^0.1.120`, and the lockfile resolves 0.1.140. `convex-test` raises the declared range to `^0.0.76`, because `^0.0.54` accepts only 0.0.54.

### Transitive Changes in the Lockfile

`pnpm-lock.yaml` also moves the packages that `next` 16.5.3 and `convex` 1.52.0 pin. Each change follows from the upgrade.

| Package                                            | Previous | New     | Cause                                |
| -------------------------------------------------- | -------- | ------- | ------------------------------------ |
| `sharp` and its `@img/sharp-*` binaries            | 0.35.3   | 0.35.6  | `next` optional dependency `^0.35.6` |
| `@img/sharp-libvips-*`                             | 1.3.2    | 1.3.5   | `sharp` 0.35.6 dependency            |
| `@swc/helpers`                                     | 0.5.15   | 0.5.24  | `next` 16.5.3 dependency             |
| `@next/safe-image-optimization`                    | none     | 0.0.5   | New `next` 16.5.3 dependency         |
| `semver`                                           | none     | 7.8.6   | `sharp` 0.35.6 dependency            |
| `ws`                                               | none     | 8.23.1  | New `convex` 1.52.0 dependency       |
| `@emnapi/runtime@1.9.1`, `@tybys/wasm-util@0.10.1` | present  | removed | `sharp` 0.35.6 dependency removed    |

No other package version changes. `@next/env`, `@next/eslint-plugin-next` and `@next/swc-*` follow the Next.js family version. `@tybys/wasm-util@0.10.3` stays for an unrelated consumer.

## Dependency Policy and Eligibility

`pnpm-workspace.yaml` keeps `minimumReleaseAge: 1440` and `minimumReleaseAgeStrict: true`. No `minimumReleaseAgeExclude` entry was added.

The target versions were younger than 24 hours at install time:

| Package                                          | Published (UTC)          | Eligible at (UTC)        |
| ------------------------------------------------ | ------------------------ | ------------------------ |
| `convex` 1.52.0                                  | 2026-12-17T00:22:12.240Z | 2026-12-18T00:22:12.240Z |
| `next`, `@next/mdx`, `eslint-config-next` 16.5.3 | 2026-12-17T05:48:56.883Z | 2026-12-18T05:48:56.883Z |

The install on 2026-12-17 used the one-off local bypass that [`docs/developer/pnpm/minimum-release-age.md`](../developer/pnpm/minimum-release-age.md) documents: `pnpm_config_minimum_release_age=0 pnpm install`. The committed lockfile pins the versions, so `pnpm install --frozen-lockfile` on pnpm 11.1.2 needs no bypass.

> **Note:** pnpm 11.3.0 and later verify release age against lockfile entries. Regenerate the lockfile or add a `minimumReleaseAgeExclude` entry before raising the pnpm version.

## Breaking Changes and Required Actions

No source or configuration change was necessary. This section records the changes that were checked and why each one needed no action.

### Next.js 16.3.0 → 16.5.3

| Change                                                                        | Status in this repository                                |
| ----------------------------------------------------------------------------- | -------------------------------------------------------- |
| `typedRoutes` stays a top-level config key                                    | `apps/webapp/next.config.ts` keeps `typedRoutes: true`   |
| `turbopack.root` stays supported                                              | `apps/webapp/next.config.ts` keeps the monorepo root     |
| `experimental.turbopackFileSystemCacheForDev` stays supported                 | Kept; the option stays off unless `TURBOPACK_FS_CACHE=1` |
| `@next/mdx` options shape is unchanged                                        | `createMDX` configuration stays the same                 |
| `experimental.appNewScrollHandler` and `experimental.lockDistDir` are removed | This repository uses neither                             |
| Node.js floor stays `>=20.9.0`                                                | Node 24 runs locally and in CI                           |
| React peer range stays `^18.2.0 \|\| ^19.0.0`                                 | `react` and `react-dom` stay at 19.2.7                   |
| Security fixes in 16.3.3, 16.3.6, 16.3.8, 16.4.1, 16.4.5 and 16.5.2           | Included in 16.5.3                                       |

### Convex 1.45.0 → 1.52.0

| Change                                                                       | Status in this repository                                           |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1.49.0 drops Node.js 20; `engines.node` is now `>=22.0.0`                    | Node 24 runs locally and in CI                                      |
| 1.50.0 requires `claims.aud` in `ctx.auth.signJwt`                           | No `signJwt` call exists                                            |
| 1.50.0 throws `ScheduledFunctionCancelingItself`                             | No `scheduler.cancel` call exists                                   |
| 1.51.1 extends `externalPackages` to workspace packages                      | No `convex.json` exists                                             |
| 1.52.0 deprecates `ctx.auth.signJwt` in mutations                            | No `signJwt` call exists                                            |
| 1.52.0 `convex dev` exits with the push error exit code                      | `scripts/start-convex-dev.ts` reads that exit code; its spec passes |
| 1.50.0 fixes child component import paths in codegen                         | No local component directory exists                                 |
| 1.49.0 adds `v.function()` validator types to codegen                        | No `v.function()` validator exists                                  |
| 1.48.0 fixes the security issues GHSA-qw8j-4xj7-6f28 and GHSA-9mw5-7p28-rvv4 | Included in 1.52.0                                                  |

Companion packages:

- `convex-helpers` 0.1.137 fixes typechecking with Convex 1.49 and later. Version 0.1.140 requires `convex ^1.49.0`.
- `convex-test` 0.0.72 raises the peer range to `convex ^1.46.0` and matches the Convex 1.50 self-cancellation behaviour.
- `@convex-dev/aggregate` 0.2.2 (peer `convex ^1.24.8`), `@convex-dev/migrations` 0.3.5 (peer `convex ^1.35.0`) and `@convex-dev/eslint-plugin` 2.0.0 (peer `convex ^1.34.1`) accept Convex 1.52.0. Their declared ranges stay unchanged.

## Generated Convex Bindings

`services/backend/convex/_generated/` needs no change. Compare `node_modules/convex/dist/esm/cli/codegen_templates/` of `convex` 1.45.0 with 1.52.0:

| Template                     | Change                                           | Effect here                                       |
| ---------------------------- | ------------------------------------------------ | ------------------------------------------------- |
| `validator_helpers.js`       | Adds output for `v.function()` validators        | No `v.function()` validator exists                |
| `component_api.js`           | Fixes child component import paths               | No local component directory exists               |
| `agentDocsPointer.js`        | New: the `convex-agent-rules` docs pointer block | Written by hand; see the next section             |
| `agentsmd.js`, `claudemd.js` | Reword the `convex-ai-start` block               | Only `npx convex ai-files install` writes it      |
| `readme.js`                  | Adds the AI-agent paragraph                      | Codegen skips it when the functions folder exists |

`api.js`, `server.js`, `dataModel.js`, `common.js` and `tsconfig.js` are unchanged. Therefore `services/backend/convex/_generated/` keeps its current content. `services/backend/convex/README.md` keeps its current content too, because `doInitConvexFolder` writes the Readme template only when the functions folder is new.

The `convex codegen` command needs a configured Convex deployment. This workspace has no deployment, so `pnpm codegen` reports `No CONVEX_DEPLOYMENT set`. Run `pnpm codegen` (or the pre-commit hook) after you configure a deployment, and commit any diff.

## Vendor-Managed Agent Blocks

Commit these blocks with the upgrade so local tool runs keep the tree clean:

| File                         | Written by                               | Block                                                       |
| ---------------------------- | ---------------------------------------- | ----------------------------------------------------------- |
| `apps/webapp/AGENTS.md`      | `next dev` 16.5.3                        | `BEGIN:nextjs-agent-rules` and `BEGIN:nextjs-agent-upgrade` |
| `services/backend/AGENTS.md` | `convex dev` and `convex codegen` 1.52.0 | `BEGIN:convex-agent-rules` docs pointer                     |
| `services/backend/CLAUDE.md` | `convex dev` and `convex codegen` 1.52.0 | `@AGENTS.md` import                                         |

`next dev` writes the Next.js blocks on every start. The Convex CLI writes the docs pointer unless it runs in CI or with a deploy key. `apps/webapp/AGENTS.md` came from a local `next dev` run. The Convex files record the 1.52.0 CLI template, because this workspace has no deployment for `convex codegen`.

Keep the `agentRules`, `experimental.agentUpgrade` and Convex AI files features enabled. Do not add `agentRules: false` or run `npx convex ai-files disable` for this upgrade.

## Migration Steps

1. Updated `next`, `@next/mdx` and `eslint-config-next` to 16.5.3.
2. Updated `convex` to 1.52.0 in `apps/webapp` and `services/backend`, and refreshed `convex-helpers` and `convex-test` in `pnpm-lock.yaml`.
3. Committed the vendor-managed agent blocks.
4. Verified `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm test:scripts` pass.

## Future Considerations

- **React 19.3**: Next.js 16.4 ships React 19.3 for the App Router. This upgrade keeps React 19.2.7, because the peer range accepts it.
- **Companion packages**: `@convex-dev/aggregate` 0.4.x needs the `name` option and an index backfill. `@convex-dev/eslint-plugin` 6.x adds five rules. Upgrade both in a separate change.
- **pnpm 11.3.0**: The lockfile pins versions that were younger than 24 hours at install time. Regenerate the lockfile or add exclusions before raising the pnpm version.
