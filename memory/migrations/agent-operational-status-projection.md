---
type: decision-log
title: Agent operational status projection
description: Migrate agent operational state from read-time derivation to daemon-authoritative facts via outbox, materialized in new Convex tables with write-time projection.
tags: [agents, outbox, daemon, convex, migration, projection]
status: active
---

# Agent operational status projection

## Context

Agent operational state is currently derived at read time in four or more places, with inconsistent rules. This inconsistency was the root cause of the AgentPanel bugs addressed by PR #1475. Operational facts (whether a process is alive and whether its daemon is connected) must be separated from participant timeline labels.

| Consumer                 | Query / hook                           | Fields derived                                  | File                                     |
| ------------------------ | -------------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| AgentPanel quick actions | `machines.getAgentViewStatus`          | `AgentRoleView.state`                           | `get-agent-view-status.ts`               |
| Sidebar remote dots      | `machines.listAgentOverview`           | `agentStatus`, `runningRoles`, `aliveRoles`     | `list-chatroom-agent-overview.ts`        |
| Status labels + isAlive  | `participants.getTeamLifecycle`        | `isAlive`, participant timeline                 | `participants.ts`, `useAgentStatuses.ts` |
| Single-room overview     | `machines.getAgentOverviewForChatroom` | same as sidebar per-room                        | `machines.ts` ~L2480                     |
| Chat list dots           | `ChatroomListingContext`               | merges overview + presence + `deriveChatStatus` | `ChatroomListingContext.tsx`             |
| Bulk start/stop          | `ChatroomDashboard`                    | `hasRunningRemoteAgents` from panel state       | `ChatroomDashboard.tsx`                  |

## Decision

- The daemon owns operational facts: PID set/clear, exit, restart phase, and desired-state changes initiated locally.
- Convex stores materialized projections in new tables, derived on write by one `deriveAgentOperationalState()` function.
- Delivery starts with a T3 immediate outbox event drained into a Convex projection mutation, matching the daemon-centric discovery pattern.
- `updateDaemonStatus` redrives projection for every role on the affected machine.
- `participant.lastStatus` remains the timeline/label stream and is not merged into operational tables.

## Schema design

`chatroom_agentRoleOperationalStatus` stores one row per `(chatroomId, role)` for the current team:

```typescript
{
  chatroomId: Id<'chatroom_rooms'>,
  role: string, // lowercase normalized
  teamId: string,
  machineId?: string,
  operationalState: 'running' | 'stopped' | 'starting' | 'circuit_open',
  isAlive: boolean, // spawnedAgentPid != null
  isRunning: boolean, // isAlive && daemonConnected
  daemonConnected: boolean,
  projectedAt: number,
  revisionKey: string,
}
```

Indexes: `by_chatroom`, unique `by_chatroom_role`, and `by_machineId`.

`chatroom_agentOperationalSummary` stores one row per chatroom:

```typescript
{
  chatroomId: Id<'chatroom_rooms'>,
  teamId: string,
  remoteConfigCount: number,
  agentStatus: 'running' | 'stopped' | 'none',
  runningRoles: string[],
  aliveRoles: string[],
  runningAgents: { role: string; machineId: string }[],
  projectedAt: number,
}
```

Index: unique `by_chatroom`.

## Projection triggers

Phase 2 wiring must cover the following sources:

- Outbox drain: PID set/clear, agent exit, restart phase, and desired-state changes.
- `updateDaemonStatus`: redrive all roles on the affected machine.
- `patchTeamAgentConfig`: desired state, circuit state, PID, and machine changes.
- `clearAllSpawnedPids`, `startAgent`, `stopAgent` (also calls `onAgentExited` for eager task release), and `recordAgentExited`.
- `transitionAgentStatus`, only for in-flight `starting` inference (`agent.requestStart`, `agent.restart`, `agent.restartPhase`).
- Team switches and config removal (`update-team.ts`, `config-removal.ts`).

> **Implementation annotation (2026-12-03, team switch).** The switch now
> implements the invariant above rather than leaving it aspirational. On a
> real switch `update-team.ts` prunes projection rows for roles outside the new
> active team (both workspace-scoped and legacy un-scoped rows). It removes rows
> whose machine is no longer registered to the owner. It also patches retained
> live rows to `stopping` with `activeWork` cleared while keeping the observed PID.
> A retained row without a machine id resolves it through its own workspace
> before being marked `stopping`. An unresolvable one is deleted so it cannot
> refuse later starts indefinitely.
> A marked room-wide `agent.stop` is recorded first; the physical terminal
> state still comes only from a daemon-confirmed `chatroom_shutdown_complete`
> fact. On completion, retained active-member rows that name that machine are
> reconciled offline. This includes rows resolved to it from their workspace
> when the switch marked them `stopping`. The machine's emission time becomes a
> room-local low-water mark that drops reordered or late facts. A row whose
> machine id cannot be resolved is removed at switch time instead of being
> reconciled. Offline reconciliation therefore only applies to rows bound to the
> confirming machine. Readers
> (`agents.getChatroomStatus`, `agents.listStatus`, `getAgentViewStatus`,
> `chatrooms.listByUserWithStatus`) derive activity only from active-member
> rows, so pre-fix remnants of departed roles are invisible until a switch
> deletes them. There is still no separate active summary table; the
> room-level verdict remains derived from role rows.

## Architecture

```mermaid
flowchart TD
  APM[agent-process-manager] --> OB[agent-lifecycle outbox T3]
  DRC[daemon-restart-cleanup] --> OB
  OB -->|drain| MUT[projectAgentLifecycleFact mutation]
  MUT --> DERIVE[deriveAgentOperationalState]
  UDS[updateDaemonStatus] -->|redrive machine| PROJ[projectAgentOperationalStatusForMachine]
  DERIVE --> ROLE[(chatroom_agentRoleOperationalStatus)]
  DERIVE --> SUM[(chatroom_agentOperationalSummary)]
  ROLE --> Q1[getAgentViewStatus]
  SUM --> Q2[listChatroomAgentOverview]
  ROLE --> Q3[getTeamLifecycle.isAlive]
```

## Progress tracker

### Phase 0 — Planning scaffold

- [x] Migration memory + index entry
- [x] Stacked PR opened against `release/v1.98.7`

### Phase 1 — Agent lifecycle outbox (daemon, BEFORE projection)

- [x] Add `agent.lifecycle` outbound event types to `outbound-event.ts`
- [x] Create `agent-lifecycle-outbox.ts` (T3 immediate, keyed by `{machineId}:{chatroomId}:{role}`)
- [x] Route `agent-process-manager` PID/exited/restart facts through outbox
- [x] Route daemon-restart-cleanup `clearAllSpawnedPids` through outbox
- [x] Add Convex receive mutation stub (`machines.projectAgentLifecycleFact`)
- [x] Add integration tests for enqueue, drain, and retry on failure

### Phase 2 — Write-time projection (Convex)

- [x] Add schema tables and indexes
- [x] Implement `derive-agent-operational-state.ts`
- [x] Implement `project-agent-operational-status.ts` (role + summary upsert and machine-scoped redrive)
- [x] Wire outbox drain to the projection mutation
- [x] Wire `updateDaemonStatus` to `projectAgentOperationalStatusForMachine`
- [x] Wire remaining mutation triggers
- [x] Add a backfill mutation for existing chatrooms
- [x] Add derivation-matrix integration tests

### Phase 3 — Reader migration (one PR commit per reader)

### Bandwidth constraints

Operational projection hot paths use role-scoped indexed reads and writes: config
patches, lifecycle transitions, and daemon connectivity changes do not scan a
whole chatroom. Full chatroom scans are reserved for team switches (where stale
role rows must be pruned) and explicit machine backfill. Summary rows carry the
remote configuration count so `none` versus `stopped` can be maintained without
reloading all configs.

- [x] `getAgentViewStatus` reads materialized role rows
- [x] `listAgentOverview` reads summary rows
- [x] `getTeamLifecycle` reads `isAlive` from role rows
- [x] `getAgentOverviewForChatroom` reads the summary row
- [ ] Production backfill migration wired into `migrations.runAll` — Skipped; cold-start deploy per 2026-08-22 decision
- [x] Verify AgentPanel, sidebar, and `deriveChatStatus` behavior is unchanged — verified in branch
- [x] Supersede or close tactical PR #1475 (closed as superseded by #1478)

### Phase 4 — Cleanup

See also [agent operational status tech debt tracker](../development/agent-operational-status-tech-debt.md).

- [x] Remove read-time derivation from migrated use cases
- [x] Remove participant `lastStatus` inference from operational projection rebuild and `getAgentViewStatus` — PR6 (#1532)
- [ ] Remove duplicate daemon-connectivity joins in queries
- [ ] Remove direct Convex mutations from `agent-process-manager` once outbox is sole path
- [ ] Update `transition-agent-status.ts` comment to point to the projection table
- [ ] Archive this migration document

## Cleanup plan

| Stage                      | Cleanup                                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| After Phase 3 reader flips | ~~Remove `IN_FLIGHT_START_STATUSES` derivation from `get-agent-view-status.ts`~~ — Done in participant-decoupling PR6 (#1532). Remove `runningConfigs` filtering from `list-chatroom-agent-overview.ts`. Remove inline `isAgentAlive(config.spawnedAgentPid)` derivation from `participants.ts`. |
| After all readers migrate  | Keep `is-agent-alive.ts` only for daemon-local use and remove it from Convex query paths.                                                                                                                                                                                                        |
| After outbox stabilization | Remove direct mutations from `agent-process-manager`; PR #1475 changes are superseded.                                                                                                                                                                                                           |
| Final archive              | Update this tracker to `status: archived` after operational and projection parity is verified.                                                                                                                                                                                                   |

## Open decisions and risks

- Cold-start deploy chosen over CI backfill (2026-08-22).
- Daemon-startup backfill wired in inbox bootstrap (`backfillAgentOperationalStatusForMachine`) — 2026-08-22.
- Merged in #1481; daemon integration Phases A–E complete.

- During the dual-write period, the projection must match old derivation before any reader flips.
- `aliveRoles` and `runningRoles` have distinct semantics and must remain distinct.
- Outbox idempotency keys must survive daemon restart.
- Team switches must delete stale role rows and the corresponding summary.

## Verified team-switch shutdown is terminal only inside one atomic reset (2026-12-03)

A marked team-switch stop is different from an ordinary stop: the daemon proves every
captured target absent and carries `stopProof: 'verified-targets'` on its shutdown fact.
The backend treats that combined fact as terminal authority only inside
`finishTeamSwitchStop`, one Convex mutation that:

- preflights the bounded exact active-member rows for the marker machine (a clipped
  prefix is never treated as exhaustive) and the superseded same-room launches;
- patches each retained row by document id to `offline`, clearing `observedPid`,
  `activeWork` and any stale error — no launch-snapshot reselection and no
  `shutdown:`/`status:` revision-string comparison;
- advances the machine's wall floor and causal position;
- deletes the superseded launches and the marker.

The wall watermark is `max(previous floor, shutdown emittedAt, largest lastEventAt on
the machine's recognized rows)`. It is compatibility/diagnostic data and must never
determine whether a later fact is causally newer. Causal order is the durable SQLite
lifecycle outbox position. It is a random journal id stored once in `schema_meta` plus the
AUTOINCREMENT row id, transported as optional `outboxOrder` on both lifecycle
mutations. Facts in the same journal must have a strictly greater sequence. After a
stamped floor an ordinary observation from a different journal is dropped. A new
verified stop may replace the journal position and preserves the numeric wall maximum.
A legitimate later fact with a smaller wall-clock time is accepted, and `lastEventAt`
stays monotonic for display.
