---
type: decision-log
title: Trio team coordination
description: Coordinator-centred enforced handoff graph and per-edge session policy for the Trio preset.
tags: [teams, trio, handoff, session-policy]
status: active
---

# Trio team coordination

Related: [Grounding messages](/architecture/grounding-messages.md), [Typed document artifacts](/architecture/document-artifacts.md).

## Context

The Trio preset separates coordination, specification, and implementation. The
risk is that a three-role team becomes another advisory mesh. Every role can
reach every other role, and session boundaries depend on whatever each sender
task happened to carry. Trio instead has one coordination hub and explicit
session boundaries per handoff edge. The coordinator groups requirements into
work packages and a plan is optional; the decisions below define the delivery
flow.

## Decisions

1. **Coordinator-centred graph.** Trio declares `handoffGraph: 'enforced'`.
   The backend derives each role's advertised and accepted targets from that
   role's handoff contract `returnsTo` list, which is the source of truth. The
   preset does not restate them. Only `specifier` ↔ `builder` skips the
   coordinator. Every other route goes through `coordinator`, including
   specialist work and the final delivery to `user`. A handoff outside the
   sender's contract is rejected with `INVALID_TARGET_ROLE` and the contract
   targets as `suggestedTargets`, before any task, message, attachment, or usage
   write. Both write paths that create a role-to-role handoff apply it:
   `messages.handoff` and `messages.sendMessage` with `type: 'handoff'` (see
   decision 12).
2. **Per-edge session policy.** Trio declares `handoffSessionRules` on the
   preset. A handoff starts from the created task's inherited envelope and, when
   a rule matches the edge, overrides only
   `TaskEnvelopeV1.sessionPolicy`. The policy stays on the target task's
   envelope (and its `startInNewSession` compatibility projection); it adds no
   schema field, index, or migration. Edges without a rule inherit the source
   task's envelope policy. In Trio: `coordinator` → `specifier` is `new`,
   `specifier` → `builder` is `new`, `builder` → `specifier` is `continue`, and
   any role → `coordinator` is `continue`.
3. **Fresh specifier sessions are deferred.** The specifier's `new` policy is
   applied to the task that a later `coordinator` → `specifier` handoff creates.
   A `builder` handback continues the specifier's session, so the specifier can
   review the package in the context that wrote the brief. The fresh session takes
   effect when the next coordinator delegation is delivered.
4. **Advisory teams are unchanged.** Duo and Solo keep
   `handoffGraph: 'advisory'` and an empty rule list. They continue to inherit
   the sender task's envelope policy, and their configured-membership handoff
   lists are unaffected.
5. **Superseded by decisions 8–11.** The specifier no longer chooses the round or holds the plan.
6. **Superseded by decisions 8–11.** The specifier no longer publishes or owns the plan message.
7. **Superseded by decisions 8–11.** Delegation cadence is no longer the specifier's call.
8. **One specifier pass per work package.** The specifier writes one complete brief, makes one builder handoff, reviews the single hand-back, reports `delivered | partial | blocked` to the coordinator, and stops. No in-package rework: rework, regrouping and the 2-failed-rework escalation (now "2 failed rework deliveries on a package") are the coordinator's. Why: each builder round trip breaks the specifier's prompt cache and runs it at long context; phase-by-phase delegation is slow for simple tasks. No edge or session-rule change.
9. **The coordinator groups requirements into sequential packages.** One package is what one builder pass can deliver and verify. A contract-changing package lands alone first. A package one brief cannot carry goes back to the coordinator with a proposed split before building.
10. **Plans are optional, architect-only, and never specifier-authored.** Default none. `Plan: required` only when the user asks for a plan or a release orders the work — the number of surfaces is not a reason. The architect is the only author. The coordinator cites `<planId>#Pn` under `## Plan phases` and omits the section when there is no plan. The specifier only reads cited phases.
11. **Single-pass brief variant.** The trio brief has one full-scope verification definition; duo keeps `focused | round-final`.
12. **The enforced graph is a routing contract, not an access boundary.**
    Chatroom access is owner-only (`checkChatroomAccess`), and a CLI session
    carries only `userId`: one session drives every role's agent. The backend
    therefore has no per-role identity, and `senderRole` is caller-claimed
    exactly as `senderAgent` is. The graph keys on the claimed role to keep
    prompts and well-behaved agents from bypassing coordination. It does not
    stop the owner, or a process running under the owner's session, from
    claiming another team role. Every write path that creates a role-to-role
    handoff applies the graph before any write — `messages.handoff` and
    `messages.sendMessage` with `type: 'handoff'`. The targets advertised to a
    role equal the targets accepted from a caller claiming that role. Binding
    roles to identity would need a per-agent credential (a schema change);
    revisit this decision if chatrooms ever admit non-owner members. Guarded by
    the `trio handoff graph and session policy` tests in
    `services/backend/convex/messages.spec.ts`.

13. **The coordinator compiles documents; the specifier decides implementation.** Each specialist publishes one typed document and hands back Summary + `## Document ids` + `## Escalation items`. The coordinator cites `<documentId>@<version>` under `## Documents` and never restates a specialist decision. The specifier reads every cited document before briefing and owns every implementation decision inside the cited authority (see [Typed document artifacts](/architecture/document-artifacts.md)).

14. **One implementation handoff to the specifier per user task by default.** The coordinator groups the task's requirements into one work package. A rework package sent because the `reviewer` or `verifier` found the delivered work incomplete is outside the budget. A re-scoped package following a specifier `blocked` or `partial` hand-back is also outside the budget. For larger tasks bringing in `architect`, `product-manager`, or `uiux-engineer`, the budget does not apply because their decisions divide the work into several packages. Those packages remain sequential and dependency-ordered under decision 9. This is coordinator-only prompt prose, with no enforcement code, counter, schema, handoff graph, or session-policy change.

## Known gap

**Duo builder delegation still inherits `continue`.** In envelope-era tasks, a
duo `planner` → `builder` handoff inherits the planner task's envelope policy.
When that policy is `continue`, the duo builder does not start a fresh session.
That contradicts the duo brief line "Each builder delegation starts a fresh
session automatically" and `HARNESS_GUIDE.md` §"Builder delegation: always a
fresh session". This decision does not change duo behaviour; the brief and the
builder table are stale for those tasks and need a separate fix.

## Consequences

- The coordinator is the only role that can address `user` or a specialist, so
  the specifier and builder contracts cannot accidentally bypass coordination.
- Delivery prompts advertise exactly the contract targets and recommend the
  contract upstream (`returnsTo[0]`) as the primary return target; enforcement
  remains backend-side, not prompt-side.
- Removing a rule or the graph policy is a forward-only behaviour change. Tasks
  already created keep their recorded envelope, so in-flight work is not
  retroactively re-routed.
- Specifier cost is bounded by one cache-breaking builder round trip per package:
  one brief, one builder pass, one report. Regrouping and rework are coordinator
  work packages.
