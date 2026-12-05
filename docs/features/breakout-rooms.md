# Feature: Breakout rooms

**Status:** Implemented for the `claude-sdk`, `opencode-sdk` and `pi-sdk` harnesses: backend, CLI, daemon, runtime image and the webapp panel.
**Last Updated:** 2026-11-30 (OpenCode and Pi run inside the room container)

---

## Overview

A breakout room is a child chatroom for running work concurrently with the main conversation.
Each room has its own messages, task queue, team structure and workspace. It runs its agent turns
inside a Docker container on the machine that hosts the parent chatroom's primary workspace. A room
runs one of three harnesses — `claude-sdk`, `opencode-sdk` or `pi-sdk`. Every one of them runs
in the room's container, never on the host. Rooms share the parent's backlog; everything else stays
per room.

A room is an ordinary chatroom with an immutable parent link. Orchestration, task claiming,
message pages and the agent daemon behave exactly as they do in a main room. The main-room
experience is unchanged.

## Requirements

- Docker Desktop or OrbStack with a running Linux engine on the machine that hosts the parent
  chatroom's primary workspace. `docker info` must succeed. OrbStack is the supported host on
  macOS; detection accepts the OrbStack operating system string.
- The room runtime image. By default the CLI pulls
  `ghcr.io/conradkoh/chatroom-breakout:<cli-version>`. The image ships the `claude`, `opencode` and
  `pi` CLIs plus this repo's `chatroom` CLI, and carries no credential. To use a locally built
  image:

  ```bash
  pnpm --filter chatroom-cli breakout-image:build
  export CHATROOM_BREAKOUT_IMAGE=chatroom-breakout:dev
  ```

  `CHATROOM_BREAKOUT_IMAGE` must be set in the environment of the daemon process.

- A provider credential stored on the machine (next sections). A room runs one harness, so the
  credential it needs is that harness's provider: `anthropic` for `claude-sdk`, `opencode` for
  `opencode-sdk` and `pi-sdk`.

The machine reports Docker as `not_installed`, `engine_down`, `ready` or `unknown`. Creating a room
is refused unless the machine reports `ready` and at least one provider credential is configured.

## Harnesses in a room

A room runs one of three harnesses, and every one of them runs inside the room's container:

| Harness        | Provider credential | How the turn runs                                                  |
| -------------- | ------------------- | ------------------------------------------------------------------ |
| `claude-sdk`   | `anthropic`         | The Claude SDK spawns its process through `docker exec`.           |
| `opencode-sdk` | `opencode`          | `opencode serve` runs inside the container; the daemon talks HTTP. |
| `pi-sdk`       | `opencode`          | `pi --mode rpc` runs as a `docker exec -i` child speaking JSONL.   |

**The room image is the harness authority.** Inside a room the agent panel offers exactly those
three harnesses. This is the image contract, whatever the host machine reports. Every other chatroom
offers the host machine's own report. Starting an agent is refused with
`BREAKOUT_HARNESS_CREDENTIAL_MISSING` when the room's machine has not stored the chosen harness's
provider credential. The message names the command to run. A harness the image does not ship is
refused with `BREAKOUT_HARNESS_UNSUPPORTED`.

**Model-catalog consequence.** A machine advertises `opencode-sdk` and `pi-sdk` whenever a room
could run them. This applies even when this machine has no `opencode` CLI and no Pi provider signed in. In a
**main room** that harness can therefore have an empty model catalog. The turn refuses and names
the remedy (install OpenCode, or `pi auth login <provider>`). The agent panel shows one line under
the model row saying the harness runs in breakout rooms, with that remedy. Inside a **room** the
harness runs from the image and the line is absent.

## Store a breakout credential

Breakout containers authenticate with a provider credential stored on the machine. The chatroom
backend never receives the secret; it records only whether one is configured and its kind. One
command group, one provider per invocation:

```bash
claude setup-token | chatroom machine breakout-credential set
printf '%s' "$ANTHROPIC_API_KEY" | chatroom machine breakout-credential set --api-key
printenv OPENCODE_API_KEY | chatroom machine breakout-credential set --provider opencode
chatroom machine breakout-credential status
chatroom machine breakout-credential remove [--provider opencode]
```

`claude setup-token` is interactive: it opens a browser and prints a token. Piping its output to
`set` keeps the secret out of your shell history and out of the process arguments.
`set` reads the secret from piped stdin until EOF, or from a hidden prompt in a terminal.
It never accepts the secret as an option and never prints it. Waiting and prompt messages
are written to stderr. It announces a pipe read immediately and allows 600 seconds total
for credential input, including browser setup. Use `--input-timeout-seconds <seconds>`
(1–86400) for a different limit. In a terminal, Enter or Ctrl-D submits and Ctrl-C cancels.
Cancellation exits 130. Input timeout, empty input, invalid options, or a credential with
internal whitespace or control characters (including terminal paste markers) exits 1. It does not
change the stored credential. Paste only the credential and rerun after an input error.
Printable credentials with an unexpected provider prefix still produce a warning and are stored.
`--provider` defaults to `anthropic`. An OpenCode key is always an API key, so `--api-key`
applies to `anthropic` only.

- Credentials are stored per machine, per Convex environment and per provider in
  `~/.chatroom/breakout/credentials.json` (version 2, file mode `0600`, directory `0700`).
- A legacy `~/.chatroom/breakout/claude-credential.json` written by an earlier CLI is still read for
  `anthropic` when the new store has no Anthropic entry. It is never written, migrated or deleted,
  so a downgraded CLI keeps working; delete the file to retire it.
- `chatroom machine breakout-credential status` prints one line per provider — `anthropic:
configured, kind: oauth_token` (or `api_key`), or `anthropic: not configured` — and the same for
  `opencode`. It never prints a value.
- `chatroom machine breakout-credential remove` deletes that provider's v2 entry, rereads the
  effective credential, and reports its presence to the backend. On a machine that still holds
  the legacy file it warns that anthropic keeps using it and reports it as configured.

`set` and `remove` print local confirmation before attempting the backend status update.
That update is limited to 10 seconds. A confirmed update exits 0. An attempted update that
fails or times out exits 1, retains the local change, and names the command to retry after
fixing connectivity. `set` then requires the credential again. A timeout means the server's result
was not confirmed: the backend may already have applied the update. If the machine is not
registered or the CLI is not authenticated, local work still exits 0. It prints instructions to
start the daemon or log in and retry. `status` reads only local credentials. Local success
alone does not prove the server's breakout availability flag is current or the token is valid.

### One credential per room

A turn receives exactly the one credential its harness needs, as an environment variable on the
`docker exec` call. `OPENCODE_API_KEY` applies to `opencode-sdk` and `pi-sdk`; `CLAUDE_CODE_OAUTH_TOKEN` or
`ANTHROPIC_API_KEY` applies to `claude-sdk`. The value travels in the docker client's own environment,
never in the process arguments. It is never baked into the image or written into the container.
Claude's session variables (`CLAUDE_CODE_*`, `CLAUDE_AGENT_SDK_*`) cross into a `claude-sdk` room
only. The host's own `CLAUDE_CODE_OAUTH_TOKEN`, `OPENCODE_*`, `PI_*`, `ANTHROPIC_*` and
cloud-provider names are never forwarded.

### API-key alternative

```bash
printf '%s' "$ANTHROPIC_API_KEY" | chatroom machine breakout-credential set --api-key
```

`--api-key` stores the value as `ANTHROPIC_API_KEY` instead of `CLAUDE_CODE_OAUTH_TOKEN`. A value
that does not look like the expected kind produces a warning, not a refusal. The expected kind starts
with `sk-ant-oat` for a setup token or `sk-ant-api` for an API key.

### Compliance note

Anthropic's Agent SDK documentation recommends API-key authentication for products built on the
SDK, with each end user authenticating with their own credentials. The OAuth `setup-token` path is
the default because it needs no API key; use `--api-key` where your organisation requires API-key
authentication.

## Create a room

Create a room from the parent chatroom's breakout rooms panel. The room starts in `provisioning`
and becomes `running` once its container is up, its workspace has been cloned, and its runtime
session exists.

A room accepts user messages before it finishes starting. The webapp composer stays available
while the room is `provisioning`. The message is stored in the room's conversation and delivered
when its agents run, exactly as a message to a `stopped` or `failed` room is. Only a retired room,
an archived parent or an offline machine refuse a user message.

This is a deliberate deviation from the UI design, which replaces the composer with a "starting"
notice. That notice is implemented and covered by tests, but it is unreachable: the backend never
reports `starting` as a cannot-send reason.

Creation is refused, with nothing written, when:

- the parent has no active primary workspace, is archived, or is itself a breakout room;
- the machine is offline;
- Docker is `not_installed`, `engine_down` or `unknown`;
- no provider credential is configured (Claude or OpenCode);
- the machine already has 3 rooms `provisioning` or `running` (the message names them);
- the parent already has 20 non-retired rooms.

The machine is always the machine of the parent's primary workspace; a room cannot be created on
another machine.

## Upgrade note: recreate existing rooms

The daemon never recreates a room container: the image and the container configuration are fixed
when the container is created. A room created before OpenCode and Pi support therefore keeps its
old container, and it has no published loopback port for the OpenCode server. Retire such a room
and create it again after upgrading:

- an `opencode-sdk` turn refuses with "Room container … publishes no OpenCode port (it was created
  before OpenCode support). Retire the room and create it again.";
- a `pi-sdk` turn fails because the old image has no `pi` binary, and `claude-sdk` keeps running
  the old image's `chatroom-exec` wrapper.

Retiring keeps the room's messages, workspace and home volume, and the new room starts from a fresh
clone of the parent's primary workspace. Nothing else needs re-creating.

## Deploy a backlog item

Deploy a parent backlog item into a new room from the item's detail in the parent work queue. The
footer's `Deploy to breakout` action opens the create dialog seeded from the item. The name is
prefilled with the item's first plain-text line and the team defaults to the parent's team.
Confirming creates the room, claims the item and writes the item's content as the room's first user
message. The item is attached to that message, so the room starts without a second prompt. The
claim never changes the item's `status`.

A deployed item reads `In breakout: <room name>` in the parent backlog, in the item's detail and in
the work queue rows. It has no deploy action. A second deploy is refused, and a duplicate submit
of the same dialog returns the room already created. The claim is presentation only: the item can
still be edited, marked for review, completed, closed or deleted.

Deploy is refused, with nothing written, when:

- the item does not exist, belongs to another chatroom, is not `backlog`, or is already claimed;
- the item has no content to send as the room's first message;
- a room cannot be created for any reason listed under "Create a room".

Retiring the room releases its claim, and so does deleting the machine that hosts it. The item keeps
the status it has, so it is back in the backlog unless its status is `pending_user_review`, `closed`
or `deleted`. The claim never changes status. A room that fails, is restarted or is stopped keeps
the claim. Archiving the parent only stops its rooms, so the claim survives that too: only the
terminal retire releases it.

## Workspace and source control

The room's workspace is a fresh local `git clone` of the parent's primary workspace at its current
`HEAD`. It is checked out on branch `breakout/<first 8 characters of the room id>`. It lives at
`~/.chatroom/breakout/rooms/<room-id>/workspace` and is bind-mounted at `/workspace`.

- Uncommitted changes in the parent are not copied into a room.
- Nothing syncs back: commits made in a room stay in that room's clone.
- The container mounts only `/workspace` and a named volume at `/home/node` (each harness's config
  and state — Claude's config and transcripts, OpenCode's and Pi's state). It never mounts the host CLI session, `~/.claude`, `~/.ssh` or `~/.config/gh`, and
  it carries no git push credentials. To publish a room's commits, push from the host checkout at
  the path above.

## Commands inside a room

The daemon runs on the host; every harness process runs in the container. Inside a breakout
shell the agent uses the `chatroom breakout` group:

```bash
chatroom breakout get-next-task --chatroom-id=<room-id> --role=<role>
chatroom breakout handoff --chatroom-id=<room-id> --role=<role> --next-role=<target>
chatroom breakout notify-user --chatroom-id=<room-id> --role=<role>
chatroom breakout backlog list|add|update|complete|reopen ...
chatroom breakout task ...
chatroom breakout messages pages|download ...
chatroom breakout plan|grounding|skill|artifact ...
```

`chatroom breakout --help` lists the full set. The read commands (`messages pages`,
`messages download`) work as in a main room. There is no
`chatroom breakout messages send` — user messages to a breakout room are sent from the webapp.
The main `chatroom <command>` forms refuse inside a breakout shell and point at
`chatroom breakout <command>`. A breakout session is bound to its room: commands against the
parent or another room fail.

The room's task queue, conversation and team are its own. The backlog is the parent's: `backlog
add` creates the item on the parent, and backlog attachments are checked against the parent.

An item deployed into a room stays on the parent. `chatroom backlog list` (and `chatroom breakout
backlog list` inside the room) marks it with `| In breakout: <room name>` on the item's `Created:`
line. Its status is unchanged, and the claim is released when the room is retired.

## How a room runs its harness

The daemon stays on the host and starts the harness for every turn. The process it starts runs
inside the room's container, and the transport is chosen to fit that harness:

- **`claude-sdk`** — the Claude SDK's `spawnClaudeCodeProcess` hook is routed through `docker exec`.
  Every Bash command and file edit of the turn happens in the container.
- **`opencode-sdk`** — `opencode serve` runs inside the container bound to `0.0.0.0:4096`. The
  container is created with `-p 127.0.0.1::4096`, an ephemeral loopback host port, so only this
  host's daemon can reach it. The daemon resolves the published port, rewrites the server's
  listening URL to the host. It drives the server with the same `@opencode/client` a main room uses,
  authenticating with the Basic-auth password `opencode serve` prints once at startup.
- **`pi-sdk`** — Pi's tools must run in Pi's own process. The room therefore runs
  `pi --mode rpc --no-session` as a `docker exec -i` child and speaks Pi's strict-JSONL RPC on its
  stdin and stdout. The model, the thinking level and the role system prompt travel in argv; the
  credential does not.

## How a room reaches the daemon

A room container cannot reach the host through `127.0.0.1`, and it must not be able to reach the
host's local web API. The daemon therefore exposes exactly one route to rooms.

- The daemon starts a breakout gateway on an ephemeral port. It listens on `127.0.0.1` on macOS and
  Windows (containers reach that as `host.docker.internal`) and on the Docker bridge gateway IP on
  Linux. It never binds `0.0.0.0`.
- The gateway serves `POST /v1/handoff` only. Every other path, including `/socket.io` and
  `/api/*`, answers `404`.
- The request carries the room's own `CHATROOM_BREAKOUT_SESSION` as a bearer token. The daemon
  compares it in constant time against the session it recorded for that room and ignores any
  session or sender the body claims. A wrong or missing token is `401`; a body over 2 MiB is `413`.
- The gateway calls the same daemon handoff used by the host CLI. The durable task record and the
  task-inbox sync complete before `chatroom breakout handoff` prints its result.
- Each `docker exec` receives `CHATROOM_BREAKOUT_GATEWAY_URL`. It never receives the host's local
  web port or token.

A room is less trusted than the host. It can reach only its own handoff, and only with its own
session. The gateway has one route. The daemon compares the bearer against the session it minted for
that room, and the backend checks it again when the handoff is written. On Linux, other containers
on the Docker default bridge can reach the listener too. They still need a valid room session
for a room this daemon owns.

If the daemon is down, or the gateway cannot be reached, `chatroom breakout handoff` exits `1` with
`BREAKOUT_GATEWAY_UNAVAILABLE` and says the handoff was not recorded. Nothing falls back to a direct
backend call: the daemon owns the lifecycle.

Linux containers created before this gateway existed have no
`host.docker.internal:host-gateway` mapping. Restart or re-provision such a room so its container is
recreated with the mapping; macOS and Windows need nothing.

## Local web API token

The daemon's local web API exposes every room's harness output, logs, daemon state and the host
handoff. Because `host.docker.internal` reaches host loopback, that API is token-gated:

- On every start the daemon writes a fresh token to
  `~/.chatroom/daemon/<machine-id>/local-web.token` (file mode `0600`, directory `0700`). `~/.chatroom`
  is never mounted into a container, so only host processes can read it.
- Every Socket.IO handshake must present the token; a browser gets it from the URL the daemon prints
  at startup (`http://127.0.0.1:<port>/#token=<token>`). `chatroom debug` and the daemon's
  `open-daemon-logs` action read it from the file. `chatroom logs` does not use the local web API —
  it reads the daemon's SQLite log database directly.
- `/api/*` and `/events/*` require `Authorization: Bearer <token>`, or `?token=<token>` for
  `EventSource`, which cannot set headers. Static assets and `GET /health` stay open so the UI can
  load.
- A token from a previous daemon start no longer works. Reload the UI from a fresh daemon URL.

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
- releases every parent backlog claim the room holds, leaving each item's `status` unchanged.

Retire is idempotent. A room is never hard-deleted, and a retired room cannot be reopened. Rooms
can be restarted from `failed`, `stopped`, or a stalled start.

Archiving the parent stops its `provisioning` and `running` rooms; they stay readable. Deleting the
machine retires its rooms (`machine_deleted`) and keeps their history. When a machine goes offline
its rooms show offline and refuse user messages; the daemon resumes them when it returns.

## Export

A parent's export omits its breakout rooms and lists `breakout_rooms` in the export's
`omittedManifest`. Exporting a breakout room directly is refused.

## Testing the container harnesses

The container tests are opt-in and need a local Docker engine plus the room image
(`pnpm --filter chatroom-cli breakout-image:build`):

```bash
# Room container, OpenCode server and Pi RPC inside real containers (dummy credentials).
CHATROOM_DOCKER_IT=1 pnpm --filter chatroom-cli test:integration

# One real OpenCode Go turn inside a room container. Skipped unless both are set.
CHATROOM_OPENCODE_LIVE=1 OPENCODE_API_KEY=sk-... pnpm --filter chatroom-cli test:integration
```

`CHATROOM_OPENCODE_LIVE_MODEL` overrides the live test's model (default
`opencode-go/deepseek-v4-flash`) and `CHATROOM_BREAKOUT_IMAGE` overrides the image for either run.
The default `pnpm test` suite never touches Docker: the container specs skip themselves without
their flag, and the live test additionally needs a real key.

## Troubleshooting

| Symptom                                                               | Cause                                                                              | Fix                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create is disabled with "Docker not installed"                        | `docker` is not on `PATH` for the daemon                                           | Install Docker Desktop or OrbStack, then refresh capabilities                                                                                                                                                                                 |
| Create is disabled with "Docker engine down"                          | Docker is installed but not running                                                | Start the engine; `docker info` must succeed                                                                                                                                                                                                  |
| Create is disabled with "credential missing"                          | No provider credential for this Convex environment                                 | Run `claude setup-token \| chatroom machine breakout-credential set`, or `printenv OPENCODE_API_KEY \| chatroom machine breakout-credential set --provider opencode`                                                                          |
| Room fails with `BREAKOUT_HARNESS_CREDENTIAL_MISSING`                 | The chosen harness's provider has no credential on this machine                    | Run the command the error names: `chatroom machine breakout-credential set` for Claude, `… --provider opencode` for OpenCode and Pi                                                                                                           |
| Room fails with `BREAKOUT_HARNESS_UNSUPPORTED`                        | The room image cannot run the chosen harness                                       | Use `claude-sdk`, `opencode-sdk` or `pi-sdk`; retire and recreate a room created from an older image                                                                                                                                          |
| OpenCode turn fails with "publishes no OpenCode port"                 | The room's container was created before OpenCode support                           | Retire the room and create it again                                                                                                                                                                                                           |
| Room fails with `BREAKOUT_IMAGE_UNAVAILABLE`                          | The image is not local and the pull failed                                         | Set `CHATROOM_BREAKOUT_IMAGE`, or run `pnpm --filter chatroom-cli breakout-image:build`                                                                                                                                                       |
| Room is stuck in `provisioning`                                       | Setup has not reported progress within its stage limit                             | The room view shows the current stage and time in stage. No stage reported: wait 6 minutes. Copying workspace: wait 10 minutes. Pulling image: wait 15 minutes. Starting container: wait 3 minutes. Then read the stage and restart the room. |
| Setup failed with Docker not ready                                    | Docker is not running on the room's machine                                        | Start Docker on the room's machine. Refresh capabilities. Restart the room.                                                                                                                                                                   |
| Room refuses user messages with `cannotSendReason: machine_offline`   | The daemon is not connected                                                        | Start it with `chatroom machine daemon start`                                                                                                                                                                                                 |
| `chatroom breakout handoff` fails with `BREAKOUT_GATEWAY_UNAVAILABLE` | The daemon is stopped, or an old Linux container has no host-gateway mapping       | Start the daemon and retry; on Linux, re-provision the room so its container is recreated                                                                                                                                                     |
| Daemon UI says "unauthorized"                                         | The token was rotated by a daemon restart, or the page was opened without the link | Open the UI from the `#token=` URL the daemon prints at startup                                                                                                                                                                               |
