# Ephemeral machine fleet

The ephemeral machine fleet runs disposable Docker containers that each carry
the `chatroom` CLI. One host-side CLI controls the fleet. The fleet does not
register a machine daemon and never opens a network listener. Slice 2 mirrors
ephemeral machine state to Convex through a persistent outbox, so the Machines
list can show it. The host state stays the source of truth.

An **ephemeral machine** is a disposable Docker container that the fleet daemon
manages, that carries the chatroom CLI, and that has no chatroom and no
workspace. It is a machine entity in the user's sense, not a daemon host in
Convex. In slice 1 it had no `chatroom_machines` row. Slice 2 adds one mirror
row with `type: 'ephemeral'`. Do not confuse it with `chatroom machine daemon`,
which manages one registered host.

This document covers slices 1 and 2. Read the product requirements and the
design for the full decision record.

## Status

- Slice 1 is local only.
- Slice 2 adds the backend mirror, the outbox, delete propagation and the
  Machines list projection. Registered-machine behaviour is unchanged.
- macOS is verified on one host: macOS arm64, Docker server 29.8.2 through
  OrbStack, Node v24.10.0.
- **Linux is unverified.** No Linux host was available. Do not claim Linux
  support until the Linux run passes. The intended Linux target is rootful
  Docker Engine.
- Rootless Linux, Windows, Podman, Kubernetes, remote Docker over `tcp://` or
  SSH, and Docker Desktop for Linux are out of scope.

## Commands

```text
chatroom ephemeral daemon start
chatroom ephemeral daemon stop
chatroom ephemeral daemon status [--require-running]
chatroom ephemeral machine create [--type=docker] [--format=text|json]
chatroom ephemeral machine list [--format=text|json]
chatroom ephemeral machine ping --machine-id=<id>
chatroom ephemeral machine delete --machine-id=<id>
```

No command requires `chatroom auth login`, `--chatroom-id`, `--role`, or a
network connection. The mirror uses a stored CLI session when one exists. A
command never fails, blocks or slows because the session or the backend is
absent.

`daemon run` and `probe` are hidden commands. The daemon and the machine call
them. Do not call them by hand.

The renamed group has no `container` command and no `--container-id` option.
There is no alias and no deprecation shim.

## Identifier

- `--machine-id` and the JSON field `machineId` carry the runtime short id of
  the ephemeral machine: the first 12 characters of the Docker container id.
- `machine create` and `machine list` print `machineId`.
- `machine ping` and `machine delete` accept `machineId`. They also resolve the
  full runtime id, which the JSON field `runtimeId` carries.
- `machine ping` and `machine delete` also accept a runtime id prefix of four or
  more characters. An ambiguous prefix fails with a named cause and changes
  nothing. A full id always resolves; a short id resolves when it is unique.
- An ephemeral `machineId` is the row key of its mirror row in
  `chatroom_machines`, when a stored CLI session exists. It is not a registered
  machine id and it never gains capability or status rows.

## Product behaviour

### Daemon

- `daemon start` starts one detached process. It returns after a real `status`
  round trip over the channel.
- A second `daemon start` reports the running PID and starts nothing.
- `daemon stop` stops every ephemeral machine, rewrites every record as
  `stopped`, removes the socket and removes the PID file. It prints the number
  of machines it stopped.
- `daemon status` prints the state, the PID, the channel path, the state
  directory and the machine count.
- `daemon status` exits 1 only when the daemon is absent and
  `--require-running` is set.
- The fleet keeps one daemon per host. The state lives in
  `~/.chatroom/fleet`. It does not share the machine daemon's PID file or state
  directory.

### Create

- `machine create` requires a running fleet daemon.
- `--type` accepts `docker` and defaults to `docker`. Another value exits 1 and
  lists the supported values.
- The command returns only after the `chatroom` CLI inside the machine answers
  one handshake with the credential that the daemon minted.
- Text output shows the machine id, the runtime id, the image and the state
  `running`.
- `--format=json` prints one object on stdout. Its identifier field is
  `machineId`; the full runtime id is `runtimeId`.
- Two parallel creates are safe. Each create gets its own credential and its
  own record.
- A failed create removes its Docker container, its credential and its record.

### List

- `list` merges the fleet records with the Docker label query. It shows the
  runtime, not only cached records.
- Each row shows the machine id, type, state, image, creation time and channel
  path.
- `--format=json` prints one array on stdout, and each entry names its
  identifier `machineId`. An empty fleet prints `[]` and exits 0.
- `list` works when the fleet daemon is dead. It reads the state file and the
  Docker label query directly. It never waits for a socket.
- `list` never prints a credential.

### Ping

- `ping --machine-id=<id>` sends one authenticated probe to the `chatroom` CLI
  inside the machine.
- It prints the reply, the in-machine CLI version, the image and the round trip
  in milliseconds.
- Exit 0 means the in-machine CLI answered with the expected credential.
- A version mismatch is a warning. It is not a failure.
- `ping` changes no state.
- `ping` exits 1 with one of these causes: `unknown-machine`,
  `machine-stopped`, `handshake-timeout`, `rejected-handshake`.
- A stopped machine fails with `machine-stopped` before any exec.

### Delete

- `delete --machine-id=<id>` stops the machine's Docker container, removes it,
  revokes the credential file and removes the record.
- `delete` queues a backend mirror delete after the local record is gone. The
  daemon flushes it. With no daemon, the local fallback queues it and the next
  daemon boot drains it.
- `delete` prints the host result and one mirror line. The mirror is `deleted`
  after a completed flush, `pending` when the outbox keeps the delete, and
  `skipped` with a reason when no backend session exists.
- `delete` works on running, stopped and orphaned machines.
- `delete` on an id that the fleet does not know exits 1 and changes nothing.
- `delete` on an id whose Docker container already vanished removes the stale
  record, prints that it cleaned up a missing Docker container, and exits 0.
- The fleet removes only Docker containers that carry both fleet labels. A
  pasted legacy breakout id cannot destroy a breakout container.
- `delete` works when the fleet daemon is dead, provided the PID is provably
  dead.

## Lifecycle and state

The daemon writes one record per ephemeral machine to
`~/.chatroom/fleet/state.json`, under the `machines` field of a version 2 file.
The record carries the runtime id, the image, the creation time, a recorded
state and the credential file name.

A version 1 state file stored the records under `containers`. The reader maps
that field into `machines`, so an existing fleet is not lost. The next write
stores version 2. A file with an unknown version is an invalid shape, and the
reader starts from an empty fleet with a warning.

`list` combines the record with the live runtime status:

| Record   | Runtime | Reported state | Cause                |
| -------- | ------- | -------------- | -------------------- |
| absent   | running | `orphaned`     | unrecorded           |
| absent   | exited  | `orphaned`     | unrecorded           |
| running  | running | `running`      | none                 |
| running  | exited  | `stopped`      | runtime              |
| stopped  | running | `running`      | runtime restarted it |
| stopped  | exited  | `stopped`      | daemon stop          |
| orphaned | running | `orphaned`     | previous daemon run  |
| orphaned | exited  | `orphaned`     | previous daemon run  |
| any      | missing | `not-found`    | runtime              |

An unrecorded machine whose Docker container no longer exists is filtered out.
A recorded machine whose Docker container no longer exists is reported as
`not-found`.

## Backend mirror (slice 2)

The host state is the source of truth. The backend row is a mirror for
visibility, and a host-side outbox retries every write until it lands.

- A mirror row carries `type: 'ephemeral'`, the fleet state, the fleet image,
  the host creation time and the backend sync time.
- The mirror never writes `alias`. A rename belongs to the backend and survives
  the next sync.
- An ephemeral row has no capability, status, liveness, workspace, agent,
  chatroom or project-root row. The machine delete guard treats a missing
  status as offline, so the existing path applies without a new guard.
- The existing 90-day cleanup may remove a row whose host never syncs again.
  Silence is not a delete signal; only the cleanup or a host delete removes a
  row.
- `getUserMachines` returns the type and the fleet projection. The
  daemon-oriented queries omit ephemeral rows.

### Outbox

- The outbox is `~/.chatroom/fleet/outbox/`, with one JSON file per machine id,
  mode `0600` in a directory with mode `0700`.
- A file holds the latest desired outcome. A delete replaces an upsert and an
  upsert never replaces a delete, so a deleted machine cannot resurrect.
- A write is atomic: a temp file then a rename. A crash never leaves a
  half-written entry.
- The fleet daemon drains the outbox on boot, after an enqueue, every 30
  seconds, on a 60-second heartbeat, and within five seconds on shutdown.
- The heartbeat re-queues an upsert for every local record, so a corrupt file
  is repaired on the next beat. The re-queue keeps the retry count and the next
  attempt time, so a beat never restarts the backoff.
- A delivery removes its entry only when the file still holds the entry that was
  sent. An in-flight upsert therefore cannot erase a newer delete.
- A retryable failure keeps the entry and backs off from one second to a
  five-minute cap. A permanent conflict, such as a type conflict or a foreign
  owner, drops the entry and logs one warning. A missing session is retryable.
- The outbox contains no credential value. It carries only machine id, backend
  URL, state, image, host name, OS, creation time and retry metadata.

### Offline and recovery rules

- A local command never waits for, fails on, or prints a backend error. The
  command reports its own local result.
- A create with an unreachable backend still exits 0 and leaves a pending
  outbox file. The row appears when the backend returns and the daemon retries.
- A delete with an unreachable backend still exits 0. The row disappears on the
  next successful drain.
- A pending entry survives a daemon restart and a host reboot.
- A silently offline host keeps its last mirrored row and sync time. The list
  does not claim the machine is gone.
- If the host state file is lost, the list keeps the last known rows. A later
  host delete still removes the row, because delete resolves the runtime id
  from Docker and queues the delete even with no local record.

## Orphan rule

- The daemon touches only Docker containers that carry both fleet labels:
  `dev.chatroom.fleet.managed=true` and `dev.chatroom.fleet.id=<fleet-id>`.
- A Docker container with the fleet labels but no record is `orphaned`. It
  stays addressable by its runtime id and it can be deleted.
- A lost or corrupt state file mints a new fleet id. The label query requires
  the fleet label key, not a fixed value, so earlier machines still appear as
  orphans.
- The fleet never queries `dev.chatroom.managed=true`. The four retired
  breakout Docker containers on the development host use that key. They never
  appear in `list` and `delete` never removes them.
- A `daemon stop` marks records `stopped` and keeps them. A hard kill leaves
  records `running`; the next `daemon start` marks them `orphaned`.
- Slice 1 has no automatic sweeper. The user deletes orphans by hand.

## Security boundary

The channel has two legs:

1. The host CLI reaches the fleet daemon over an `AF_UNIX` socket at
   `~/.chatroom/fleet/fleet.sock`. The socket file mode is `0600`.
2. The daemon reaches the machine over the Docker exec stream. The daemon
   starts every interaction.

The machine never dials the daemon. A bind-mounted Unix socket fails on macOS
because the socket lives in the macOS kernel and the Docker container runs in a
Linux VM. The measured failure is `ECONNREFUSED`. The two-leg design opens no
listening network socket, which is stronger than "no listener on an interface".
Slice 2 adds one outbound Convex client in the fleet daemon. It connects to the
configured backend; the container still dials nothing.

- No command prints a port number.
- No command, error or JSON output contains a credential value.
- The daemon mints one credential per machine. The value is 32 random bytes as
  base64url. The host file is
  `~/.chatroom/fleet/credentials/<credential-id>.token` with mode `0600`, in a
  directory with mode `0700`.
- Measured: Docker accepts a bind mount whose host source is missing at
  `create` time, then creates a directory at that source on `start`. The
  daemon therefore creates the credential path as an empty owner-only file
  before `create`, writes the value into that same file between `create` and
  `start`, and refuses to start the Docker container unless the path is a
  regular file. The in-place write keeps the inode that Docker bound.
- The daemon mounts that one file read-only at
  `/run/chatroom/fleet/credential`. It never passes the credential through an
  environment variable.
- The probe inside the machine reads the file and returns the value. The daemon
  compares that value with the file it minted. A wrong value is a rejected
  handshake.
- Deleting a machine removes the host credential file. A copy left inside a
  deleted Docker container matches no fleet record.
- A machine cannot start an action on any fleet record. Only a host CLI
  request, carried by the daemon, changes fleet state.
- The Docker API is root-equivalent. Slice 1 already needs that API to create
  machines, so the exec leg adds no new privilege.

## Failure causes

Every failure uses the standard `❌` message and one `💡` suggestion.

| Cause                  | Meaning                                                   |
| ---------------------- | --------------------------------------------------------- |
| `docker-unavailable`   | No Docker socket, or Docker is not running                |
| `docker-socket-denied` | The Docker socket is not permitted for this user          |
| `docker-api-error`     | Docker answered with an error status                      |
| `image-missing`        | The fleet image is absent; run `ephemeral:image`          |
| `unknown-machine`      | No fleet machine matches the id                           |
| `machine-stopped`      | The ephemeral machine is not running                      |
| `handshake-timeout`    | The in-machine CLI did not answer in time                 |
| `rejected-handshake`   | The probe answered with a different or missing credential |
| `daemon-not-running`   | The fleet channel is absent or not answering              |
| `state-unreadable`     | The credential file or the state file cannot be used      |
| `protocol-error`       | A request or response line is malformed                   |

A TCP Docker endpoint never prints its authority. The message names the
endpoint source instead: "the Docker endpoint from `DOCKER_HOST`", "the Docker
endpoint from the active Docker context", or "the default Docker endpoint".

## Fleet image

The image installs the CLI tarball from the current branch:

```bash
pnpm --filter chatroom-cli ephemeral:image
```

This runs `publish:prepare`, copies the tarball into
`packages/cli/.ephemeral-image/`, and builds `chatroom-ephemeral:<version>` for
the host architecture. The tag carries the CLI version. `list` shows the image,
so a stale build is visible.

The image is local. Slice 1 does not publish it to a registry.

## Experiment success condition

Run both host families. A pass on one family does not prove the other.

```bash
pnpm --filter chatroom-cli proof:ephemeral
```

The macOS run passes when all of these hold:

1. One `daemon start` starts one fleet daemon. No command prints a port.
2. Two parallel `machine create` calls produce two machines. Each create is
   confirmed by its own handshake.
3. `machine list --format=json` parses and contains exactly those two machine
   ids.
4. `machine ping` on each id returns a version and a round trip.
5. `machine delete` on each id leaves an empty fleet. `docker ps -a` filtered by
   `dev.chatroom.fleet.managed=true` is empty.
6. After `daemon stop` and `daemon start`, leftover machines appear as
   `stopped` or `orphaned`, and every one still deletes.
7. No command output contains a credential value or a port number.
8. The four legacy breakout Docker containers are unchanged.

The Linux run uses the same sequence on rootful Docker Engine. It is a release
gate. It is unverified in this slice.

### Mirror proof (slice 2)

Run this against the local Convex development deployment and Docker:

```bash
pnpm --filter chatroom-cli proof:ephemeral-sync
```

The proof uses a temporary HOME and an anonymous session, so it never touches
the developer's login or fleet. It passes when all of these hold:

1. `daemon start` and `machine create` mirror exactly one row with
   `type: 'ephemeral'`, state `running`, the fleet image, a creation time and a
   sync time.
2. No capability, status or liveness row exists for the machine.
3. `daemon stop` mirrors `stopped`; `daemon start` keeps the row and advances
   the sync time.
4. `machine delete` removes the row and writes a tombstone with
   `initiatedBy: user`.
5. A delete with no daemon leaves an outbox file; the next `daemon start`
   drains it and the row disappears.
6. A delete with the backend unreachable exits 0 and prints `Mirror: pending`.
7. No ephemeral row remains for the proof user.

## Recovery: delete everything

Use these steps when a proof or an experiment leaves machines behind.

1. Stop the daemon:

   ```bash
   chatroom ephemeral daemon stop
   ```

2. List every fleet Docker container:

   ```bash
   docker ps -a --filter label=dev.chatroom.fleet.managed=true
   ```

3. Delete each machine through the CLI. If the daemon is dead, the local
   fallback still works and queues the backend delete:

   ```bash
   chatroom ephemeral machine delete --machine-id=<id>
   ```

4. Confirm that the fleet is empty:

   ```bash
   chatroom ephemeral machine list --format=json
   docker ps -a --filter label=dev.chatroom.fleet.managed=true
   ```

5. Start the daemon once so any queued mirror delete drains, then stop it:

   ```bash
   chatroom ephemeral daemon start
   chatroom ephemeral daemon stop
   ```

6. Remove the fleet directory only after every Docker container is gone. This
   removes the state file, the socket, the log, the outbox and any leftover
   credentials:

   ```bash
   rm -rf ~/.chatroom/fleet
   ```

A row whose delete never drained stays visible until the next drain or the
90-day cleanup. Never remove the fleet directory while an outbox file remains,
because that file is the only copy of a pending delete.

The legacy breakout Docker containers carry `dev.chatroom.managed=true`. These
steps never select them and never delete them. Use the command in
`docs/migrations/v1.161.0-remove-breakout-rooms.md` if you want to remove them.

## Verification

```bash
# Unit suites
pnpm --filter chatroom-cli test

# Docker-gated integration suite; skips when Docker is absent or the image is missing
pnpm --filter chatroom-cli test:integration

# End-to-end proof on the current host
pnpm --filter chatroom-cli proof:ephemeral

# Slice 2 mirror proof; needs the local Convex development deployment and Docker
pnpm --filter chatroom-cli proof:ephemeral-sync
```

## Limits of slices 1 and 2

- One fleet per host.
- No resident in-machine client, streaming, watch mode, health check,
  auto-restart or auto-scaling.
- No credential rotation, audit log or multi-user access control.
- No `--format=json` for `ping` and `delete`. Exit codes carry the result.
- No user-supplied image, volume, bind mount or file copy.
- No backend-initiated delete, start, stop or shell on the host.
- No new machine control, route, tab or filter in the webapp.
- No export, import, project roots, repositories, backups, harness chips or
  usage for an ephemeral machine.
- No live streaming faster than the sync beat, and no alert when a host stops
  syncing.
- No schema, mutation or cleanup change outside the mirror contract that slice
  2 already added.
