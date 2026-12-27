---
type: decision-log
title: Harness authoring requirements
description: A new harness supports both session modes and local AI Gateway models where its SDK allows.
tags: [harness, direct-harness, main-room, ai-gateway, authoring]
status: active
---

# Harness authoring requirements

## Context

The DeepSeek harness work exposed two documentation gaps. The guides presented the direct-harness path and the main-room path as independent options. They also said nothing about local AI Gateway integration for harnesses.

A harness could ship for one session mode only. The direct-harness-only DeepSeek bug showed the cost: main-room users could not select the harness.

A harness could also ship without local AI Gateway support. Its gateway models then did not appear in the model selector.

## Decisions

1. **A harness supports both session modes.** A new harness must support direct-harness sessions and main-room team sessions. A harness that supports only one session mode is a bug.
2. **A harness integrates with the local AI Gateway where its SDK allows it.** A new harness must show `chatroom-local-ai-gateway` models in `listModels()` and `listProviders()` so they appear in the model selector. When the SDK cannot accept a custom base URL or provider declaration, leave the harness id out of `GatewayHarness` and do not list gateway models for the harness. Record the exception in the harness section of `packages/cli/README.md`, the "Existing harness reference" table (section 7) of `HARNESS_GUIDE.md`, and the harness design note in `memory/architecture/`.
3. **The rule applies to new harnesses.** Existing harnesses keep their documented limitations until follow-up work closes them. Do not treat an existing gap as acceptable for a new harness.

## Where the rule lives

- [`packages/cli/src/daemon/infrastructure/local/harness/services/HARNESS_GUIDE.md`](../../packages/cli/src/daemon/infrastructure/local/harness/services/HARNESS_GUIDE.md) — main-room contract, required capabilities, gateway integration, and the new-harness checklist.
- [`packages/cli/src/daemon/infrastructure/local/harness/DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md`](../../packages/cli/src/daemon/infrastructure/local/harness/DIRECT_HARNESS_IMPLEMENTATION_GUIDE.md) — direct-harness contract, required capabilities, gateway integration, and the checklists.
- [`packages/cli/src/daemon/ai-gateway/README.md`](../../packages/cli/src/daemon/ai-gateway/README.md) — gateway integration steps and the exception record.
- [`packages/cli/README.md`](../../packages/cli/README.md) — user-facing harness requirements and current limitations.
- [`AGENTS.md`](../../AGENTS.md) — repository-level rule.

## Current limitations

- `codex-sdk` and `antigravity-sdk` have no direct-harness adapter.
- `claude-sdk`, `cursor-sdk`, `codex-sdk`, and `antigravity-sdk` have no local AI Gateway integration.
