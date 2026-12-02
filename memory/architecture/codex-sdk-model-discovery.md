---
type: decision-log
title: Codex SDK model discovery from the machine's Codex catalog
description: Pressing refresh asks the machine's own Codex CLI for its model catalog, so a newly released Codex model reaches the picker with no Chatroom release; Chatroom keeps no server-side Codex list, keeps [reasoning=none] as a default-sentinel alias, and needs one daemon upgrade before the server Codex catalog retires.
tags: [model-catalog, codex-sdk, daemon, discovery, reasoning-effort, rollout, testing]
status: active
---

# Codex SDK model discovery from the machine's Codex catalog

## Context

The `codex-sdk` harness had no model discovery of its own: its daemon service returned an empty list, and the server-side catalog (`HARNESS_MODEL_CATALOG['codex-sdk']`, built from a `CodexModelId` string-literal union) replaced that empty result on every refresh. The workspace refresh button therefore could not surface a newly released Codex model — GPT-6.2 included — and adding one took a Chatroom release plus a hand-edited id list. This record replaces that inversion: Codex models are discovered on the machine, and the server keeps no Codex list at all.

## Decisions

1. **The machine's Codex is the source.** Every discovery cycle runs one asynchronous `execFile(resolveCodexExecutablePath(), ['debug', 'models'], …)` — the same bundled executable `@openai/codex-sdk` spawns, in its normal refresh-capable mode, inheriting the daemon's environment, `CODEX_HOME` and existing Codex login. It is an argument array, never a shell, with `encoding: 'utf8'`, a 30-second timeout, `killSignal: 'SIGKILL'`, `maxBuffer: 8 * 1024 * 1024` and `windowsHide: true`. There is one process read per cycle and no result cache; `--bundled`, the `~/.codex/models_cache.json` cache file, any OpenAI HTTP API and any new credential are never used.
2. **Visible models only, with per-model efforts.** Only entries with `visibility === 'list'` enter the picker; `hide`, absent and unknown visibility values never appear and are not inspected. A malformed _visible_ entry fails the whole read rather than publishing a partial catalog. Each visible model emits its plain id, then its `[reasoning=none]` alias, then exactly the efforts its own entry advertises intersected with the shared vocabulary. There is no cross-product against the global grammar, so a model advertising only low/medium/high does not gain max/ultra. `default_reasoning_level` is informational and is not forced into the plain choice.
3. **One finite, shared effort vocabulary and one sentinel.** `CODEX_REASONING_LEVEL_VALUES` in `services/backend/src/domain/entities/harness/codex-sdk.model-variants.ts` is the single list — `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent` — and `CODEX_MODEL_VARIANT_COMBINATIONS` is derived from it so no second list exists. The daemon's recognised effort set is that array minus `none`, checked against the SDK's own `ModelReasoningEffort` union with `satisfies`, so a renamed or removed SDK effort stops compiling instead of being cast. `none` is Chatroom's sentinel meaning "omit `modelReasoningEffort`" — not a literal SDK effort and not a per-model promise of disabled reasoning. Unknown future effort strings are dropped, never coerced.
4. **`[reasoning=none]` stays as a compatibility alias on every visible model**, even when the source never advertises an effort called `none`. Existing saved favourites and launch configs reference it, and `apply-agent-config.ts` refuses a saved model id that is absent from the offered list; keeping the alias means those selections keep decoding and spawning with the same semantics without rewriting user data. A stored explicit effort the provider no longer supports can still fail remotely — the catalog does not silently rewrite a saved selection.
5. **No server-side Codex list, union or static fallback.** `CatalogBackedHarness` is `Extract<AgentHarness, 'claude-sdk'>`, `HARNESS_MODEL_CATALOG` holds only Claude, `getCatalogEndpoints` fetches Claude only, and both overlay paths (`applyCatalogOverlay`, `nextSnapshotAfterHarness`) refuse a supplied `codex-sdk` entry so a stale server map cannot erase local discovery through any path. A successful discovery replaces the Codex snapshot exactly, so a retired or hidden id disappears instead of being resurrected. Claude's catalog, the machine model payload (`Record<string, string[]>`) and the picker UI are unchanged.
6. **Failure and empty reads retain the previous snapshot.** The adapter rejects instead of returning `[]`; the discovery wrapper converts a rejection to installed-with-no-models; manual refresh then fails the whole cycle with "Codex model discovery returned no visible models. Check the local Codex login and daemon logs, then refresh again." and mutates nothing, while background discovery logs once, skips only that harness's commit and keeps its cached entry as other harnesses commit. With no prior entry none is fabricated. Not-installed behaviour (removal) is unchanged. A failed backend mutation leaves the committed snapshot and fingerprint untouched so the next cycle retries.
7. **Two locks, two scopes.** `modelsRefreshLock` (one permit) wraps a complete cycle — catalog fetch → discovery → commit — so a manual refresh waits for an in-flight cycle and then performs its own source read, instead of coalescing into an older result; `modelsPushLock` (one permit) still wraps read → merge → push → commit of the whole snapshot map, because the backend replaces the map on every push. Acquisition order is always cycle lock then push lock, no per-harness commit reacquires the cycle lock, `withPermits` releases on failure or interruption, and per-harness discovery stays concurrent inside a cycle. The locks are daemon-instance state, not distributed locks: the existing one-active-writer-per-machine assumption is unchanged.
8. **One endpoint survives as a deprecated compatibility stub.** `api.harnesses.codexSdk.listModels({ sessionId })` keeps `SessionIdArg`, `requireSession` and its `string[]` return shape while returning `[]`, documented as Codex-discovered-locally. It is not a source and not a fallback: new daemons never call it.

## What the source does and does not guarantee

Normal mode asks Codex to refresh its catalog, which is why a newly published model id needs no Chatroom release. Freshness beyond that is bounded by Codex itself: the output carries no trustworthy provenance or staleness metadata, so Chatroom accepts any valid, nonempty result and may report the refresh as changed or unchanged. If Codex serves its cached catalog during an upstream or auth outage, the result is used as-is — Chatroom cannot label it freshly fetched, and adds no TTL, timestamp, etag, cache deletion or synthetic freshness signal. `codex debug models` is an undocumented debug interface rather than a promised public SDK method, so that compatibility risk is isolated in one adapter and a changed subprocess protocol or SDK effort vocabulary is the case that needs an adapter update. A listed model is also not an entitlement promise: the release must still be available to that machine's Codex account and configuration, and this is catalog discovery, not a guarantee that every shown model is entitled for every inference request. CI never spawns a real Codex binary and has no Codex login; the adapter is tested through its exec port with JSON fixtures, including a synthetic future slug.

## Where the code lives

- `packages/cli/src/daemon/infrastructure/local/harness/services/codex-sdk/codex-sdk-model-catalog.ts` — `readCodexSdkModelCatalog(executablePath, execFile)`: the process read, JSON validation, visibility filtering and variant expansion.
- `packages/cli/src/daemon/infrastructure/local/harness/services/codex-sdk/codex-sdk-agent-service.ts` — `listModels()` composes the adapter with `resolveCodexExecutablePath()`; `buildThreadOptions` maps a recognised effort to `ThreadOptions.modelReasoningEffort` with no cast, and plain/`none` omit it.
- `services/backend/src/domain/entities/harness/codex-sdk.model-variants.ts` — the one vocabulary and the derived variant combinations.
- `services/backend/src/domain/entities/harness/model-catalog.ts` — the Claude-only server catalog.
- `packages/cli/src/daemon/entry/models-refresh.ts` — Claude-only catalog fetch, the local-discovery-only guard, the empty-read policy for both cycle kinds, and the cycle lock.
- `packages/cli/src/daemon/entry/daemon-services.ts` — `modelsRefreshLock` and `modelsPushLock` on the one mutable daemon state.
- `services/backend/convex/harnesses/codexSdk.ts` — the deprecated authenticated `[]` query.
- Snapshot path, unchanged: `api.machines.refreshCapabilities` → `chatroom_machineAvailableModels` (`machine-available-models.ts`, which skips JSON-equal writes so subscriptions do not churn) → `api.machines.getMachineModels` → `useMachineModels` → model picker.

## Rollout and compatibility

An old daemon cannot acquire the new behaviour from a server deploy: it has no Codex adapter and treats the empty or absent local result as authoritative while its overlay substitutes the server list. **Upgrade or install the new daemon before retiring the server Codex catalog** on deployments where old daemons must keep operating; retiring first would let an unupgraded daemon's next refresh replace its Codex choices with an empty list. The new daemon works against both old and updated backends because the machine model payload is unchanged. There are no migrations or backfills: a stored snapshot is replaced on the next successful refresh and preserved on a failure, and favourites and launch configs are neither rewritten nor invalidated by an unknown base id. There are no new credentials, no token lifecycle, no schema or index change, no new public endpoint and no picker change — the refresh button's existing pending/completed/unchanged/failed reporting is the user-visible feedback.

## Tests that pin the rule

- `packages/cli/src/daemon/infrastructure/local/harness/services/codex-sdk/codex-sdk-model-catalog.test.ts` — the adapter through its exec port: arguments and options, fresh read per call, list-only visibility, per-model efforts, unknown efforts dropped, duplicate slugs merged, canonical schema acceptance, prefix once, and sanitized failures that do not leak output.
- `packages/cli/src/daemon/infrastructure/local/harness/services/codex-sdk/codex-sdk-agent-service.test.ts` — every recognised effort reaches `ThreadOptions.modelReasoningEffort` as the matching typed value, while plain and `none` omit it.
- `packages/cli/src/daemon/entry/codex-sdk-model-refresh.test.ts` — the real `refreshModelsEffect` (what the `daemon.refreshCapabilities` command runs) with only ports substituted: newly released and synthetic future ids reach the pushed `availableModels`, the stored phantom disappears, the Codex catalog endpoint is never queried, and a failed or empty read preserves the stored snapshot.
- `packages/cli/src/daemon/entry/models-refresh.background-race.test.ts` — deterministic barriers for cycle ordering: a manual cycle cannot read its source while a background cycle holds the lock, its newer result is the final push, per-harness discovery stays concurrent, a failed cycle releases the permit without advancing state, and a background empty Codex read keeps its cached entry while another harness commits.
- `services/backend/convex/machines.models.spec.ts` — arbitrary future ids and `ultra`/`persistent` variants round-trip through real `refreshCapabilities` / `getMachineModels`, ownership is enforced, and an equal push does not churn `updatedAt`.
- `services/backend/convex/harnesses.spec.ts` and `services/backend/src/domain/entities/harness/model-variant.test.ts` — the deprecated Codex query authenticates and returns `[]`, and the nine-value grammar accepts `none` without accepting foreign parameters.

## Consequences

- Adding a Codex model no longer needs a Chatroom release, a server catalog edit or a CLI package bump. Only a changed `debug models` protocol or a changed SDK effort vocabulary requires an adapter update.
- A broken local Codex login now surfaces as a failed refresh with an actionable message rather than a quietly emptied picker, and the previously discovered list stays in the picker.
- A manual refresh can wait for an in-flight startup or background cycle. That wait is deliberate serialization of source epochs, not a regression: returning an older result as newer is the bug being closed.
- The undocumented debug command is accepted as a compatibility risk concentrated in one file, chosen over owning an OpenAI credential lifecycle or shipping a frozen model list.

## Alternatives rejected

- Patching GPT-6.2 ids into the static list, keeping a frozen Codex fallback array, or unioning discovery with the old snapshot — every one of these resurrects a retired id and re-creates the release-per-model problem.
- `--bundled`, or reading `~/.codex/models_cache.json`, as a "current models" source: `--bundled` skips refresh and the cache says nothing trustworthy about freshness.
- Deleting the cache to force a refresh, fabricating timestamps, or extracting ChatGPT/local auth tokens for a separate HTTP client — a second credential lifecycle Chatroom does not own.
- A TTL or result cache, a version counter on the wire, or a second persisted catalog, to order discovery results; one single-permit lock on existing daemon state is sufficient.
- Expanding every model across the whole global grammar, treating `none` as a literal SDK effort, coercing unknown effort strings, or keeping the `as ModelReasoningEffort` cast.
- Claiming mocked discovery output proves the live button path in CI, or running a real Codex binary in CI.

## Related

- [Harness and model default selection](/architecture/harness-default-selection.md) — this change alters only the _offered_ choices for `codex-sdk`; the saved-choice/favourite/default precedence and the first-visible-model fallback are unchanged.
- Design decision `mn788rp3zbq4zh046nevz6j0d98kbdhz@1` (architect, chatroom document).
