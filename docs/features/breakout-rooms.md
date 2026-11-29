# Feature: Breakout rooms

**Status:** Backend and CLI implemented (Claude SDK only); the breakout rooms webapp panel ships separately.
**Last Updated:** 2026-11-29

---

## Overview

A breakout room is a child chatroom for running work concurrently with the main conversation.
Each room has its own messages, task queue, team structure and workspace, and runs its Claude
Code turn inside a Docker container on the machine that hosts the parent chatroom's primary
workspace. Rooms share the parent's backlog; everything else stays per room.

A room is an ordinary chatroom with an immutable parent link, so orchestration, task claiming,
message pages and the agent daemon behave exactly as they do in a main room. The main-room
experience is unchanged.

## Requirements

- Docker Desktop or OrbStack with a running Linux engine on the machine that hosts the parent
  chatroom's primary workspace. `docker info` must succeed. OrbStack is the supported host on
  macOS; detection accepts the OrbStack operating system string.
- The room runtime image. By default the CLI pulls
  `ghcr.io/conradkoh/chatroom-breakout-claude:<cli-version>`. To use a locally built image:

  ```bash
  pnpm --filter chatroom-cli breakout-image:build
  export CHATROOM_BREAKOUT_IMAGE=chatroom-breakout-claude:dev
  ```

  `CHATROOM_BREAKOUT_IMAGE` must be set in the environment of the daemon process.

- A Claude credential stored on the machine (next section).

The machine reports Docker as `not_installed`, `engine_down`, `ready` or `unknown`. Creating a
room is refused unless the machine reports `ready` and a credential is configured.

## Store the Claude credential

Breakout containers authenticate with a Claude Code credential stored on the machine. The chatroom
backend never receives the secret; it records only whether one is configured and its kind.

```bash
claude setup-token | chatroom machine breakout-credential set
```

`claude setup-token` is interactive: it opens a browser and prints a token. Piping its output to
`set` keeps the secret out of your shell history and out of the process arguments. `set` reads the
secret from piped stdin, or from a hidden prompt in a terminal; it never accepts the secret as an
option and never prints it.

- The credential is stored per machine and per Convex environment in
  `~/.chatroom/breakout/claude-credential.json` (file mode `0600`, directory `0700`).
- `chatroom machine breakout-credential status` prints `configured: yes, kind: oauth_token`
  (or `api_key`) or `configured: no`; it never prints the value.
- `chatroom machine breakout-credential remove` deletes the entry and clears the backend flag.

### API-key alternative

```bash
printf '%s' "$ANTHROPIC_API_KEY" | chatroom machine breakout-credential set --api-key
```

`--api-key` stores the value as `ANTHROPIC_API_KEY` instead of `CLAUDE_CODE_OAUTH_TOKEN`. A value
that does not look like the expected kind (it should start with `sk-ant-oat` for a setup token or
`sk-ant-api` for an API key) produces a warning, not a refusal.

### Compliance note

Anthropic's Agent SDK documentation recommends API-key authentication for products built on the
SDK, with each end user authenticating with their own credentials. The OAuth `setup-token` path is
the default because it needs no API key; use `--api-key` where your organisation requires API-key
authentication.

## Create a room

Create a room from the parent chatroom's breakout rooms panel. The room starts in `provisioning`
and becomes `running` once its container is up, its workspace has been cloned, and its runtime
session exists.

Creation is refused, with nothing written, when:

- the parent has no active primary workspace, is archived, or is itself a breakout room;
- the machine is offline;
- Docker is `not_installed`, `engine_down` or `unknown`;
- no Claude credential is configured;
- the machine already has 3 rooms `provisioning` or `running` (the message names them);
- the parent already has 20 non-retired rooms.

The machine is always the machine of the parent's primary workspace; a room cannot be created on
another machine.

## Workspace and source control

The room's workspace is a fresh local `git clone` of the parent's primary workspace at its current
`HEAD`, checked out on branch `breakout/<first 8 characters of the room id>`. It lives at
`~/.chatroom/breakout/rooms/<room-id>/workspace` and is bind-mounted at `/workspace`.

- Uncommitted changes in the parent are not copied into a room.
- Nothing syncs back: commits made in a room stay in that room's clone.
- The container mounts only `/workspace` and a named volume at `/home/node` (Claude config and
  transcripts). It never mounts the host CLI session, `~/.claude`, `~/.ssh` or `~/.config/gh`, and
  it carries no git push credentials. To publish a room's commits, push from the host checkout at
  the path above.

## Commands inside a room

The daemon runs on the host; only the Claude process runs in the container. Inside a breakout
shell the agent uses the `chatroom breakout` group:

```bash
chatroom breakout get-next-task --chatroom-id=<room-id> --role=<role>
chatroom breakout handoff --chatroom-id=<room-id> --role=<role> --next-role=<target>
chatroom breakout notify-user --chatroom-id=<room-id> --role=<role>
chatroom breakout backlog list|add|update|complete|reopen ...
chatroom breakout task ...
chatroom breakout messages pages|download|grep ...
chatroom breakout plan|grounding|skill|artifact ...
```

`chatroom breakout --help` lists the full set. The read commands (`messages pages`,
`messages download`, `messages grep`) work as in a main room; there is no
`chatroom breakout messages send` — user messages to a breakout room are sent from the webapp.
The main `chatroom <command>` forms refuse inside a breakout shell and point at
`chatroom breakout <command>`. A breakout session is bound to its room: commands against the
parent or another room fail.

The room's task queue, conversation and team are its own. The backlog is the parent's: `backlog
add` creates the item on the parent, and backlog attachments are checked against the parent.

## Review indicator

The parent's breakout list marks a room as needing you when an agent in it:

- hands off to the user;
- marks a backlog item for review;
- enters the `error` status.

Opening the room (or explicitly marking attention seen) clears the indicator for that room. A
later trigger raises it again. Retired rooms never count.

## Retiring a room

Retire from the breakout rooms panel. Retirement:

- stops the room's agents and stops its container (the container and its volume are kept);
- marks the room `completed` and read-only, and revokes its room sessions;
- keeps its messages, workspace, volume and audit rows.

Retire is idempotent. A room is never hard-deleted, and a retired room cannot be reopened. Rooms
can be restarted from `failed` or `stopped`.

Archiving the parent stops its `provisioning` and `running` rooms; they stay readable. Deleting the
machine retires its rooms (`machine_deleted`) and keeps their history. When a machine goes offline
its rooms show offline and refuse user messages; the daemon resumes them when it returns.

## Export

A parent's export omits its breakout rooms and lists `breakout_rooms` in the export's
`omittedManifest`. Exporting a breakout room directly is refused.

## Troubleshooting

| Symptom                                                             | Cause                                      | Fix                                                                                                |
| ------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Create is disabled with "Docker not installed"                      | `docker` is not on `PATH` for the daemon   | Install Docker Desktop or OrbStack, then refresh capabilities                                      |
| Create is disabled with "Docker engine down"                        | Docker is installed but not running        | Start the engine; `docker info` must succeed                                                       |
| Create is disabled with "credential missing"                        | No credential for this Convex environment  | Run `claude setup-token \| chatroom machine breakout-credential set`                               |
| Room fails with `BREAKOUT_IMAGE_UNAVAILABLE`                        | The image is not local and the pull failed | Set `CHATROOM_BREAKOUT_IMAGE`, or run `pnpm --filter chatroom-cli breakout-image:build`            |
| Room is stuck in `provisioning`                                     | Seeding or container start failed          | Read the room's lifecycle error, then restart the room; a transient report failure is retried once |
| Room refuses user messages with `cannotSendReason: machine_offline` | The daemon is not connected                | Start it with `chatroom machine daemon start`                                                      |
