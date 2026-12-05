---
type: decision-log
title: Breakout rooms
description: Child chatrooms that run agent harnesses inside Docker containers, share the parent's backlog, and keep one chatroom orchestration and message model.
tags: [breakout, docker, containers, cli, access-control, attention]
status: active
---

# Breakout rooms

Related: [Daemon request lifecycle](/architecture/daemon-request-lifecycle.md),
[Chatroom transfer registry invariants](/architecture/chatroom-transfer-registry.md),
[Machine management invariants](/architecture/machine-management.md),
[Trio team coordination](/architecture/trio-team-coordination.md).

## Context

A main chatroom is blocked while its agents work in one conversation. Breakout rooms let a user
run other work concurrently. Each room needs its own conversation, task queue, team and working
directory, and must not fight the parent's workspace or credentials. The feature is inert until a machine reports Docker `ready` and holds at least one provider credential (Claude or OpenCode); there is no feature flag.

## Decisions

1. **A room is an ordinary chatroom row plus a link.** `chatroom_rooms` gains an immutable
   `breakoutParentId`, and `chatroom_breakoutRooms` holds the room's machine, container identity
   and lifecycle. Messages, tasks, team structures, workspaces, participants and the message page
   model stay in the existing chatroom-keyed tables. That is what keeps orchestration and message
   viewing shared: a room is a chatroom, not a second stack.
2. **Every harness runs in the container; the daemon stays on the host.** The daemon keeps the
   command inbox, status, restarts, native delivery and git panels. All three container harnesses
   are routed into the room's container. `claude-sdk` goes through the Claude SDK's
   `spawnClaudeCodeProcess` hook, and `opencode-sdk` goes through `opencode serve` inside the
   container reached over a published loopback port. `pi-sdk` goes through `pi --mode rpc` over
   `docker exec -i` (decision 9). Every Bash command and file edit of an agent turn happens inside
   the room's container, and the keeper process and the turn loop are unchanged.
3. **The room is a real access boundary.** A CLI session carries only `userId`, so handing it to a
   container would let a room write anywhere. The container instead gets a room-scoped session in
   `chatroom_breakoutSessions`. Only `requireChatroomAccess` reads that table, and only under the
   explicit `'shared'` or `'agent'` policy; `validateSession`, `requireSession`, `getSession` and
   `requireMachineOwner` never read it. A breakout session works for its own room only, and fails
   with `BREAKOUT_COMMANDS_REQUIRED` on parent-room user/agent surfaces.
4. **Prompts differ only in the CLI invocation token.** One `CommandSurface` (`main` | `breakout`)
   renders every prompt command site through `cliCommand(cli, group, rest)`: `chatroom` on the
   host, `chatroom breakout` in the container. The breakout commands keep `--chatroom-id`, which
   the CLI verifies against the bound room. A two-render parity test proves that the main and
   breakout renders of every role and template differ only on those command lines. No
   breakout-specific prose exists.
5. **Breakout capability rides the existing refresh path in its own small table.**
   `chatroom_machineBreakoutCapabilities` holds the Docker state and `{configured, kind}` and is
   written by `machines.refreshCapabilities`; the large `chatroom_machineCapabilities` row is not
   rewritten. `checkedAt` is patched only when the state changes or it is more than ten minutes
   old, so `getBreakoutAvailability` does not re-run on every heartbeat.
6. **A room reaches the host through one authenticated gateway route, and the local web API is
   token-gated.** `127.0.0.1` inside a container is the container, and on macOS
   `host.docker.internal` reaches host loopback. So the local web API was both unreachable for the
   wrong reason and reachable for the wrong caller. That API exposes every room's harness output,
   logs, daemon state and `cli.handoff`. The daemon therefore runs a second, single-route listener:
   `POST /v1/handoff`, authenticated with the room's own `CHATROOM_BREAKOUT_SESSION` compared in
   constant time against `runtime.json`. It forms the session from the bearer and ignores any body
   `sessionId`/`senderAgent`. It calls the unchanged `CliGatewayService.handoff`, so the daemon
   stays the lifecycle owner and the durable record completes before the room's CLI returns. It
   binds `127.0.0.1` on darwin/win32 and the Docker bridge gateway on Linux, never a wildcard, and
   containers always get `--add-host host.docker.internal:host-gateway`. Separately every local web
   Socket.IO handshake and every `/api/*` and `/events/*` request requires the per-start token in
   `~/.chatroom/daemon/<machineId>/local-web.token` (0600). A room shell with no gateway URL, an
   unreachable daemon, or a failed Linux bridge lookup reports `BREAKOUT_GATEWAY_UNAVAILABLE` and
   records nothing. There is no direct-to-Convex fallback. The threat model is asymmetric: a room is
   less trusted than the host and can reach only its own handoff. On Linux, other containers on the
   Docker default bridge can reach the listener. They still need a valid room session for a room
   this daemon owns.
7. **A deploy claim is two optional fields on the item, plus one sparse index.** `chatroom_backlog`
   gains `breakoutClaimChatroomId` and `breakoutClaimedAt`; both present is a claim, and the sparse
   `by_breakout_claim` index lists only claimed rows. The item row is the aggregate root, and one
   field pair cannot hold two claims. So there is no claim table, no backfill and no claim
   history: the room keeps the history. The claim is orthogonal to `status`, which no claim path
   rewrites. `createBreakoutRoom` is the only claiming writer. It checks the deploy precondition,
   claims the item and writes the item's content as the room's first user message in one
   serializable mutation. So a refusal writes nothing and a duplicate submit returns the same room.
   `retireBreakoutRoom` is the only release path. A claim is presentation only in the parent UI: it
   never blocks a lifecycle action.

8. **Credentials are per provider in a v2 machine store; the backend sees presence only.**
   `~/.chatroom/breakout/credentials.json` (`version: 2`, dir 0700, file 0600, keyed by Convex URL)
   holds `{ anthropic?, opencode? }`, each `{ kind, secret, updatedAt }`, written atomically. A
   legacy `claude-credential.json` is still read for `anthropic` when the v2 store has no anthropic
   entry, and is never written, migrated or deleted. So a downgraded CLI keeps working. The backend
   records only `{ provider, configured, kind }` in `chatroom_machineBreakoutCapabilities`
   (`claudeCredential`, `opencodeCredential`); the secret never crosses. `set` reads the secret
   from piped stdin to EOF or a hidden prompt, never from argv. Both input modes have a
   600-second total deadline, configurable with `--input-timeout-seconds` (1–86400); piped reads
   announce their wait on stderr. Enter or Ctrl-D submits terminal input; Ctrl-C cancels with
   exit 130. Invalid input or input timeout exits 1 without a write. Internal
   whitespace/control characters, including terminal paste markers, are rejected; printable
   provider-prefix mismatches remain warnings. `set` and `remove` print local truth before a
   command-scoped, abortable 10-second presence mutation. An attempted but unconfirmed mutation
   exits 1 without rolling back local work; an unregistered or unauthenticated local setup exits
   0 with prerequisite guidance. Retrying uses the same presence-only mutation; no automatic
   retry, migration, or new reactive status stream is introduced. Each turn forwards exactly the one credential
   its harness needs as `-e NAME`, with the value in the docker client's own environment. That is
   `OPENCODE_API_KEY` for `opencode-sdk`/`pi-sdk`, and `CLAUDE_CODE_OAUTH_TOKEN` or
   `ANTHROPIC_API_KEY` for `claude-sdk`. `CLAUDE_CODE_*` and `CLAUDE_AGENT_SDK_*` names cross into a
   `claude-sdk` room only.
9. **Two container transports, one per process model.** OpenCode already exposes an HTTP server, so
   a room runs `opencode serve` inside its container on port 4096. The container publishes
   `127.0.0.1::4096` (ephemeral loopback host port). The daemon resolves that port, rewrites the
   listening URL to the host, and drives it with the same `@opencode/client` a main room uses. It uses
   the Basic-auth password the server prints once at startup. Pi's tools must run in Pi's own
   process, and Pi documents a strict-JSONL RPC. So a room runs `pi --mode rpc --no-session` as a
   `docker exec -i` child and speaks that RPC on its stdin/stdout. The model, thinking level
   and role system prompt go in argv, never the credential. Claude keeps its SDK hook over
   `docker exec`.
10. **The room image is the harness authority.** In a room the harness list is
    `BREAKOUT_SUPPORTED_HARNESSES` (`claude-sdk`, `opencode-sdk`, `pi-sdk`) — the image contract —
    whatever the host reports. Every other chatroom uses the host capability report. So a machine
    advertises `opencode-sdk` and `pi-sdk` even without the host `opencode` CLI or a signed-in Pi
    provider, because a room can run them. The consequence is documented rather than hidden.
    In a main room that harness's model catalog can be empty and the turn refuses naming the remedy.
    The panel says the harness runs in breakout rooms. In a room the same harness runs from the image and that hint does not apply.

## Lifecycle

`provisioning → running | failed`; stalled `provisioning → provisioning` (restart; thresholds
`BREAKOUT_PROVISIONING_STALL_MS`); `running ↔ stopped`; `failed`/`stopped → provisioning`
(restart); any state → `retired`, which is terminal. `retired` sets
`chatroom_rooms.status = 'completed'`, revokes the room's sessions, disables its scheduled
prompts, stops its agents and stops (never removes) its container. Messages, the host workspace
and the home volume are kept, so the room becomes a read-only history. Retire is idempotent; a
late `running` report after retire is ignored and the daemon then stops the container. Archiving
the parent moves its `provisioning`/`running` rooms to `stopped`; deleting a machine retires its
rooms with `retiredReason: 'machine_deleted'`. Nothing is ever hard-deleted. Retiring a room is also
the single release owner for its backlog claims. `releaseBreakoutClaims` clears every claim the room
holds and leaves each item's `status` alone. So a released item returns to the backlog unless it is
already `pending_user_review` or `closed`. A `failed` or restarted (`provisioning`) room keeps its
claim, and archiving the parent only moves its rooms to `stopped`. So the claim survives an archive
too. Only the terminal `retired` exit releases it, including the retire that machine deletion
performs.

## Access policies

`requireChatroomAccess` takes `'user' | 'shared' | 'agent'` and defaults to `'user'`. `'shared'`
covers surfaces an agent and a user both use inside the room (task claim/read, participants,
skills, plans, groundings, backlog). `'agent'` covers agent-authored writes (handoff, notify,
plan/grounding publish). Web sessions send user messages to a breakout room in every lifecycle
state except `retired`. `provisioning`, `running`, `stopped` and `failed` all accept and store the
message, and a `provisioning`/`stopped`/`failed` room delivers it when its agents run. A CLI session
on a breakout room is refused with `BREAKOUT_COMMANDS_REQUIRED`. A breakout room's backlog resolves
to the parent through one scope helper; the task queue and conversation stay per room. Agent configuration accepts only `BREAKOUT_SUPPORTED_HARNESSES` (`claude-sdk`, `opencode-sdk`, `pi-sdk`) on the room's own machine and working directory. It refuses a harness whose provider credential that machine has not stored (`BREAKOUT_HARNESS_CREDENTIAL_MISSING`). Host command runs and agentic queries are refused with
`BREAKOUT_FEATURE_UNAVAILABLE`.

## Review indicator

`chatroom_breakoutAttention` holds one row per room with a timestamp per trigger
(`handoffToUserAt`, `backlogReviewAt`, `agentErrorAt`) and `seenAt`. Triggers are
`max(existing, now)`, so a trigger that commits after a seen write re-raises the indicator.
`getBreakoutAttentionCount` counts rooms whose latest trigger is later than `seenAt`;
`updateBreakoutAttentionSeen` clears it. Retired rooms never count.

## Caps and seeding

Three `provisioning`/`running` rooms per machine and twenty non-retired rooms per parent. The
create mutation checks both before any write. A room's workspace is a fresh `git clone` of the
parent's primary workspace at its current HEAD on branch `breakout/<chatroomId[0..8]>`. It is a clone,
not a worktree: a worktree's `.git` points outside the bind mount. Uncommitted parent changes are
not copied, and nothing syncs back. The container mounts only `/workspace` (the clone) and a named
volume at `/home/node`. It gets exactly the one credential its harness needs per exec, never the host CLI session or `~/.claude`, `~/.ssh`, `~/.config/gh`.

## Compliance caveat

Anthropic's Agent SDK documentation recommends API-key authentication. The user chose the OAuth
`setup-token` flow for iteration 1, so it is the default; `chatroom machine breakout-credential
set --api-key` stores an `ANTHROPIC_API_KEY` instead. The credential lives only on the machine
(`~/.chatroom/breakout/credentials.json`, 0600, keyed by Convex URL; a legacy `claude-credential.json` is still read for anthropic). The backend records only `{configured, kind}` per provider. The caveat is documented in the user guide and does not block.

## Accepted deviations

- Reconcile clears stray exec children only at daemon startup, not on the capability refresh. A
  refresh can land while a turn is in flight, and `chatroom-exec-kill --all` would abort that
  turn. One daemon per machine (pid lock) means strays can only be left by a previous process.
- A transient failure of the post-start `running` report is retried once. If both attempts fail,
  the room stays `provisioning` while its container runs until its stall limit, then the user can
  restart it. A `starting_container` room becomes restartable after three minutes.
- Linux containers created before the breakout gateway existed lack the
  `host.docker.internal:host-gateway` mapping. The daemon does not recreate containers, so such a
  room reports `BREAKOUT_GATEWAY_UNAVAILABLE` until it is re-provisioned; documented in the user
  guide rather than repaired automatically.
- A user message is accepted and stored while a room is `provisioning`, `stopped` or `failed`, not
  only while it is `running`. This is deliberate backend behaviour: `cannotSendReasonFor` reports
  only `retired`, `parent_archived` and `machine_offline`, and `assertBreakoutUserSendAllowed`
  accepts a web user message in every other state. The UI design's "This room is starting. You can
  send messages once it is running." composer notice is implemented and tested but unreachable.
  No backend path returns `starting`, and the downstream e2e asserts the composer is present in
  a starting room. PR 1 keeps the shipped behaviour and the tested notice rather than changing the
  read model to match the design.
- The local web token is rotated per daemon start and only ever printed in the daemon's startup
  URL. A browser tab from a previous start is unauthenticated until it is reopened from the new
  link. The daemon does not add a second auth bypass for it.
- Room containers are never recreated, so the image and the container configuration are fixed at
  create time. A room created before OpenCode/Pi support keeps its old container. It has no
  published OpenCode port (`opencodeHostPort()` refuses with "publishes no OpenCode port … Retire
  the room and create it again"). It also keeps running the old image. The fix is retire-and-create,
  documented in the user guide; the daemon does not recreate containers.

## Export disclosure (spec D12)

`breakout_rooms` is a `CHATROOM_SCOPED_FAMILIES` entry classified `excluded`. The parent export
omits rooms and lists the family in `omittedManifest`; exporting a breakout room directly is
refused with `BREAKOUT_ROOM_EXPORT_UNSUPPORTED`.

## References

- User guide: [docs/features/breakout-rooms.md](../../docs/features/breakout-rooms.md).
- Backend: `services/backend/convex/breakoutRooms.ts`,
  `services/backend/src/domain/usecase/breakout/*`, `services/backend/src/domain/entities/breakout-room.ts`.
- Daemon runtime: `packages/cli/src/daemon/infrastructure/local/breakout/*` (container lifecycle,
  exec env, and the `breakout-gateway-server.ts` / `breakout-gateway-runtime.ts` handoff gateway).
- Local web token: `packages/cli/src/daemon/local-web/server/local-web-token.ts`.
- Gateway and token tests:
  `packages/cli/src/daemon/infrastructure/local/breakout/breakout-gateway-server.test.ts`,
  `breakout-gateway-runtime.test.ts`, `breakout-runtime-registry.test.ts`, `breakout-exec-env.test.ts`;
  `packages/cli/src/infrastructure/cli-gateway/breakout-handoff-gateway.test.ts`,
  `handoff-gateway.test.ts`; `packages/cli/src/daemon/local-web/server/local-web-token.test.ts`,
  `create-local-web-server.test.ts`, `routes.test.ts`;
  `packages/cli/src/commands/diagnostics/local-daemon.test.ts`.
- Prompt surface: `services/backend/prompts/cli/command-surface.ts`.
- Container harness transports: `packages/cli/src/daemon/infrastructure/local/harness/services/opencode-sdk/opencode-room-serve.ts`,
  `packages/cli/src/daemon/infrastructure/local/harness/services/pi-sdk/pi-room-rpc.ts`, and the
  per-exec env in `packages/cli/src/daemon/infrastructure/local/breakout/breakout-exec-env.ts`.
- Credential store and command: `packages/cli/src/infrastructure/breakout/breakout-credential-store.ts`,
  `packages/cli/src/commands/machine/breakout-credential.ts`.
- Harness authority: `services/backend/src/domain/usecase/agent/assert-agent-harness-available.ts`,
  `services/backend/src/domain/usecase/breakout/assert-breakout-agent-target.ts`,
  `apps/webapp/src/modules/chatroom/components/agent-controls/harnessSource.ts`.
- Container tests: `opencode-container.integration.test.ts`, `pi-container.integration.test.ts`,
  `opencode-live-container.integration.test.ts` (all under
  `packages/cli/src/daemon/infrastructure/local/harness/services/`).
