---
type: decision-log
title: Harness and model default selection
description: Every agent card shows a usable harness and model from the strongest saved source, then from a claude-sdk-first default. The Setup wizard applies that default to permanent roles only, so optional helper agents stay opt-in.
tags: [agents, harness, model, defaults, setup-wizard, agent-panel, testing]
status: active
---

# Harness and model default selection

## Context

Every daemon now reports `claude-sdk`, `opencode-sdk` and `pi-sdk`, because all three run inside a breakout room image. Before that, a fresh role pre-selected a harness only when the machine reported exactly one, so a three-harness report left every fresh card empty. The Setup wizard blocked `Start Agents` on a harness pick for every required role, and an agent card opened with nothing chosen. Returning to the pre-branch experience needs a stated default. The first attempt at one (pure "fill every card") would have launched every optional helper agent of the `trio` preset on each chatroom creation. This entry records the rule that replaced both.

## Invariant

Every agent card shows a harness and a model whenever any source can supply one. The sources are tried in one order. The last step — the default — fills a card only where the surface must start that role.

## Decisions

1. **One precedence chain.** First the user's in-session choice, then the saved launch snapshot (`roleConfigs` for machine/role), then the team config harness. Then the machine favourite, then the default. This is what `initialization.ts`, `favoriteDefaults.ts` and `modelSelection.ts` already implement. The default is appended at the bottom rather than given a new source of truth. `seededFromConfig` marks the snapshot/team-config case so a favourite default can never override it. `favoriteDefaultBlocked` still refuses to override an explicit pick, a running agent or a saved snapshot.
2. **`claude-sdk` first, else the first offered harness.** `fallbackHarness` in `apps/webapp/src/modules/chatroom/components/agent-controls/initialization.ts` picks `claude-sdk` when the offered list contains it — the long-standing default of both surfaces. Otherwise it picks the first harness offered. `null` only when nothing is offered. The model is the first visible model for the chosen harness, which is the existing `deriveSelectedModel` fallback.
3. **The default fills permanent roles only in the Setup wizard.** `SetupAgentTeamStep` must start the team's permanent roles. Their cards are therefore filled, so `Start Agents` needs no input. An ephemeral (optional) card is left unconfigured. It starts only when a saved snapshot, team config, favourite or the user's own pick configured it. That is the existing `rolesToShow.filter(role => roleConfigs.has(...))` batch filter. The gate is the `isDefaultHarnessAllowed(role, setupMode)` helper in `apps/webapp/src/modules/chatroom/components/AgentPanel/InlineAgentCard.tsx`, which passes `defaultHarnessAllowed` to `useAgentControls`. The room panel — which starts a role only on an explicit per-card action — keeps the default for every role, ephemeral included. Consequence: the wizard's Start block now means "a permanent role cannot be configured", and it says so. `setupStartBlockMessage.ts` explains a missing harness or an empty model catalog, and only names roles when the machine could still be configured by hand.
4. **Inside a breakout room the default follows the room's contract.** `withRoomHarnesses` replaces the offered list with the room image's harnesses. The default is therefore derived from what the image runs. It never names a harness the backend would refuse (`assert-agent-harness-available.ts`). A room without `claude-sdk` defaults to its first harness.

## Tests that pin the rule

- `apps/webapp/src/modules/chatroom/components/agent-controls/initialization.test.ts` — `claude-sdk` with three harnesses, the first offered harness without `claude-sdk`, and `defaultHarnessAllowed: false` leaving an opt-in role unconfigured.
- `apps/webapp/src/modules/chatroom/components/setup/InlineAgentCard.setupMode.test.tsx` — a permanent setup card is filled; an opt-in setup card stays empty and reports no config.
- `apps/webapp/src/modules/chatroom/components/setup/SetupAgentTeamStep.setupMode.test.tsx` — Start dispatches one command per permanent role with no input. An untouched optional card is skipped. Picking a harness on it adds it to the batch. The Start block reports `roles` / `no-harness` / `no-models`.
- `apps/webapp/src/modules/chatroom/components/setup/setupStartBlockMessage.test.ts` — the three kinds and both loading gates.
- `apps/webapp/src/modules/chatroom/components/AgentControls.roomHarness.test.tsx` — a room without `claude-sdk` defaults to its first harness.
- `apps/webapp/src/modules/chatroom/components/AgentControls.favoriteDefault.test.tsx` — saved snapshot, team config, favourite and explicit pick each beat the default.
- `apps/webapp/src/modules/chatroom/components/AgentControls.optionalRoleHint.test.tsx` — the hint appears only for an opt-in role inside the wizard.
- `apps/webapp/src/modules/chatroom/components/AgentControls.loading.test.tsx` — pending harness and model labels, and the settled empty states.

## Consequences

- Two deferred items are named rather than solved. The default is not credential-aware inside a breakout room. A room whose only stored credential is OpenCode still defaults to `claude-sdk` and refuses on the first start with the remedy copy. Model-catalogue quality per harness is unchanged (an empty catalog blocks with an honest message).
- There is no user-facing "default harness" setting: machine favourites already are that control, and a second one would create two answers to the same question.
