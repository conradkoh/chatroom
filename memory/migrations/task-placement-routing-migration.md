---
type: decision-log
title: Task delivery placement routing migration
description: Progressive migration from launch-request routing and one-shot task inbox events to one placement row per (chatroom, role) and one placement-derived status feed.
tags: [tasks, inbox, daemon, convex, migration, placement]
status: active
---

# Task delivery placement routing migration

## Context

Task delivery routed from `chatroom_agentLastSentLaunchRequests` and woke the daemon through one-shot `chatroomWorkspaceTaskInbox` events. The migration replaces routing with one `chatroom_agentRolePlacements` row per `(chatroomId, role)` and makes the placement-derived `daemon.taskStatus.listActive` feed the only wake and hydration source.

## Phase status

| Phase | Scope                                                                | Status                         |
| ----- | -------------------------------------------------------------------- | ------------------------------ |
| P1    | Repair the start gap, typed redelivery reason, and stop-switch reset | Shipped (PR #2003)             |
| P2    | Placement table, dual-write, dual-read fallback                      | Shipped (PR #2004)             |
| P3    | One stop contract for every stop path                                | Shipped (PR #2006)             |
| P4    | One start contract and start rehydration                             | Shipped (PR #2007)             |
| P5    | One reactive feed; stop writing the task inbox events                | This change                    |
| P6    | Durable daemon task store and local transitions                      | Optional, deferred             |
| P7    | Remove the routing fallback and drop `chatroomWorkspaceTaskInbox`    | Part 1 shipped; part 2 pending |

## Compatibility window

- **Start:** 2026-12-18, with P5 on branch `feat/task-delivery-p5-reactive-feed`, stacked on P4.
- **Minimum duration:** one release cycle (for example 14 days or one minor release) after P5 deploys.
- **Read fallback:** removed in P7 part 1. `resolveRolePlacement` returns the placement only. `daemon.taskStatus:getLegacyRoutingCounts` reports zero when no legacy row remains.
- **Legacy saved-config writes:** `chatroom_agentLastSentLaunchRequests` keeps being written as the per-workspace saved-configuration store. No config reader moves to the placement.
- **Legacy task inbox:** P5 stops writing `chatroomWorkspaceTaskInbox` and removes the daemon event queue, acknowledgement, and watchers. The table, its schema entry, and the legacy `listPending` and `markProcessed` endpoints remain for the compatibility window.

## P7 contract

P7 runs after the compatibility window and the zero-legacy-rows check.

1. Count `chatroom_agentLastSentLaunchRequests` rows for active team structures whose `(chatroomId, role)` has no placement. Count pending `chatroomWorkspaceTaskInbox` rows.
2. If the check is not zero, run `convertRemainingLaunchRequests` (idempotent, per-row, `batchSize: 25`).
3. Remove the legacy fallback branch from `resolveRolePlacement` (P7 part 1).
4. Add `purgeTaskInboxEvents` while `chatroomWorkspaceTaskInbox` remains in the schema. Run `pnpm migrate`.
5. In the next change, drop `chatroomWorkspaceTaskInbox` and remove its purge migration and `allMigrationReferences` entry together.
6. Keep `chatroom_agentLastSentLaunchRequests` and `getLastSentLaunchRequestForRole` for the two workspace-scoped saved-config readers.
