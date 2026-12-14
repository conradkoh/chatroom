# Ephemeral machine fleet

The ephemeral machine fleet runs disposable Docker containers that each carry
the `chatroom` CLI. One main daemon controls the fleet for its Convex backend.
Each container runs a reduced chatroom daemon that owns its machine row. The
host never opens a network listener.

An **ephemeral machine** is a disposable Docker container that the fleet daemon
manages, that carries the chatroom CLI, and that has no chatroom and no
workspace. Slice 3 gives each machine its own backend credential and starts the
reduced daemon inside the container. That daemon registers one
`chatroom_machines` row with `type: 'ephemeral'`, sends heartbeats, and reports
its capabilities. Do not confuse it with `chatroom machine daemon`, which
manages one registered host.

This document covers slices 1, 2, 3 and 4. Read the product requirements and
the design for the full decision record.

## Status

- Slice 1 started local only. The fleet image is now published to GHCR.
- Slice 2 added the backend identity and state writes and the Machines list
  projection. Slice 3 retires those host writes. The host keeps only the
  delete.
- Slice 3 adds the machine credential, the reduced in-container daemon and
  revocation on delete.
- Slice 3 also passes the host GitHub token to each new machine as one read-only
  file.
- Slice 4 adds one backend mutation that starts a machine asynchronously, a
  durable request row with six named setup steps, and a host pull loop in the
  fleet daemon. No UI is built in this slice.
- macOS is verified on one host: macOS arm64, Docker server 29.8.2 through
  OrbStack, Node v24.10.0.
- **Linux is unverified.** No Linux host was available. Do not claim Linux
  support until the Linux run passes. The intended Linux target is rootful
  Docker Engine. Local-backend reachability from a Linux container is also
  unverified: a loopback host URL maps to `host.docker.internal`, which a
  rootful Linux Docker Engine does not resolve without extra host wiring.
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

`machine create` requires a stored CLI session for the selected backend and a
reachable backend. It mints the machine credential before it starts the
container. Other commands need no `--chatroom-id` or `--role`, and no command
blocks because the backend is slow.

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
- An ephemeral `machineId` is the row key of its machine row in
  `chatroom_machines`. The in-container daemon registers it. It is not a
  registered machine id, and it never gains a chatroom or workspace binding.
- The container daemon reads the machine id from `os.hostname()`. Docker sets
  the container hostname to the first 12 characters of the container id, which
  is the id the host mints the credential for. The host cannot send the id in
  the environment, because Docker fixes the environment at `create` time.
- `CHATROOM_MACHINE_ID` is a test and local override for the machine id.
  Production leaves it unset, so the container hostname remains the id source.

## Product behaviour

### Daemon

- A main daemon starts one fleet daemon for its Convex URL. `daemon start` on
  its own stays valid for a standalone fleet and targets the current URL.
- The fleet root is `~/.chatroom/fleets/<urlHash>`, where `<urlHash>` is the
  first 8 hex characters of SHA-256 of the Convex URL. Two URLs produce two
  roots, two fleet ids and two sockets on one host.
- The main daemon passes its resolved URL to the fleet child. The child never
  reads a shell URL that differs from its owner.
- A live fleet child with the same CLI version is adopted. A child with a
  different recorded version is stopped and replaced.
- A 30-second supervisor restarts a child that exits. It doubles the interval
  after a failure and returns to 30 seconds after a success.
- A failed readiness check logs one warning and does not stop the main daemon.
- A stopping main daemon leaves the fleet child alone when another main daemon
  already owns this URL's PID lock. The successor adopts the child.
- `daemon stop` stops every scoped ephemeral machine, rewrites every record as
  `stopped`, removes the socket and removes the PID file. It prints the number
  of machines it stopped. `chatroom machine daemon stop` also stops the fleet
  daemon for its URL.
- `daemon status` prints the backend URL, the PID, the channel path, the scoped
  state directory and the machine count.
- `daemon status` exits 1 only when the daemon is absent and
  `--require-running` is set.
- Docker operations carry the scoped fleet id. A stop for URL A never touches a
  container that belongs to URL B.
- The first scoped start retires the legacy `~/.chatroom/fleet` root once. It
  stops the legacy daemon, stops the containers recorded in the legacy state
  and renames the root to `~/.chatroom/fleet-retired-<timestamp>`. A legacy
  directory with no machines is renamed without a Docker call.
- The daemon also queues backend deletes. It never writes ephemeral identity or
  state; the in-container daemon owns that row.

### Create

- `machine create` requires a running fleet daemon, a stored CLI session and a
  reachable backend.
- `--type` accepts `docker` and defaults to `docker`. Another value exits 1 and
  lists the supported values.
- Create order is `docker create`, mint, write every credential file, `docker
start`, probe handshake, registration. A mint failure removes the container
  and never starts it.
- Before `docker create`, create reads the host GitHub token with `gh auth
token` in a shell-free child process. The read has a five-second deadline.
- A missing, unauthenticated or slow `gh` does not block create. Create mounts
  no GitHub token file, writes one warning to the fleet log and continues.
- The same failure reports one warning code to the backend for an ephemeral
  chatroom setup, so the nested row can name the missing prerequisite. The code
  is `git-missing`, `gh-missing`, `gh-unauthenticated` or `gh-check-failed`.
  `gh-check-failed` also reports a credential-helper write that did not apply.
  A create outside an ephemeral setup has no row to carry it.
- When the read succeeds, create delivers the token as a third read-only mount
  and names that path in `CHATROOM_GITHUB_TOKEN_FILE`.
- The token value never appears in the image, the container environment, argv or
  a log line.
- The backend address comes from the host's own `CHATROOM_CONVEX_URL` value. A
  loopback address maps to `host.docker.internal`; a hosted address is
  unchanged. The image carries no address.
- The command returns only after the `chatroom` CLI inside the machine answers
  one probe handshake and the in-container daemon registers and marks itself
  online.
- Text output shows the machine id, the runtime id, the image and the state
  `running`.
- `--format=json` prints one object on stdout. Its identifier field is
  `machineId`; the full runtime id is `runtimeId`.
- Two parallel creates are safe. Each create mints its own credential and gets
  its own record.
- A failed create removes its Docker container, its host credential files and
  its record, and revokes the backend credential.
- A backend that is unreachable or a session that is absent exits 1 and starts
  no container. The message names the backend and the login command.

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
  revokes every host credential file and removes the record.
- `delete` queues a backend delete after the local record is gone. The daemon
  flushes it. With no daemon, the local fallback queues it and the next daemon
  boot drains it.
- The backend delete revokes the machine credential in the same transaction as
  the tombstone. A repeat delete succeeds and still revokes.
- `delete` prints the host result and one backend line. The line is `deleted`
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
`~/.chatroom/fleets/<urlHash>/state.json`, under the `machines` field of a version 2 file.
The record carries the runtime id, the image, the creation time, a recorded
state, the probe credential file name and, when present, the machine credential
and GitHub token file names.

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

## Machine credential and in-machine daemon (slice 3)

Each ephemeral machine authenticates as itself. The host mints one credential,
delivers it as a read-only file, and the in-container daemon owns the machine
row.

- The host mints one credential per create through
  `machines.createMachineCredential`. The raw token (`crm_` plus 43 base64url
  characters) is returned once. The backend stores only its SHA-256 hash.
- The credential binds the owner and one machine id. A second mint for the same
  id revokes the first.
- Delegation is one level deep. Only an active host `cliSessions` row may mint.
  A machine credential cannot mint another credential.
- A machine credential authorizes machine operations only:
  `register`, `markDaemonOnline`, `markDaemonOffline`, `daemonHeartbeat`,
  `refreshCapabilities` and `reportCapabilitiesRefreshResult`, each for its own
  machine id. It authorizes no chatroom, document, message, workspace file,
  command inbox or machine delete.
- The container daemon registers `type: 'ephemeral'` with the fleet image and
  the host creation time, marks online, reports its capabilities, then
  heartbeats every five minutes.
- It is a reduced daemon. It starts no agent, workspace, file, git, folder,
  task-inbox, local-web or outbox stack. It never calls `initDaemon` and never
  reads or writes `machine.json`.
- The image entry point is Node running `dist/index.js` as PID 1, so `docker
stop` reaches the daemon and `markDaemonOffline` runs.
- The daemon retries a missing or empty machine credential file for up to five
  seconds while the read-only mount settles. After that it exits 1.
- The daemon retries an empty or unreadable GitHub token file the same way. If
  the file is still unreadable after five seconds, the daemon warns and runs
  without a token.
- A slice 2 row keeps its id, type and alias. The first registration from its
  machine upgrades it in place.

### Host GitHub token

The host passes its own GitHub token to each new machine, so a tool inside the
machine can authenticate to GitHub without an interactive login. The token is
host configuration. It is not a chatroom credential, the backend never sees it,
and no backend call can revoke it.

- Create reads the token with `gh auth token`. The read is a child process with
  an argument array, no shell and a five-second deadline. The deadline stops the
  command and every child it started.
- A missing, unauthenticated or slow `gh` does not block create. Create mounts
  no token file, writes one warning to the fleet log and still creates the
  machine.
- The same failure also reports one code to the backend setup row, so the nested
  child row shows one muted line. The step `deliver-credentials` still succeeds:
  a machine without a token is usable.
- The warning names the missing token and its reason. The reason is one of:
  `gh` is not installed, `gh` is not authenticated, the deadline expired,
  `gh` printed no token, `gh` printed an unexpected value, or the read failed.
  The reason never contains a token value.
- On success the token file is
  `~/.chatroom/fleets/<urlHash>/credentials/<token-id>.github-token` with mode `0600`, in a
  directory with mode `0700`. The fleet mounts it read-only at
  `/run/chatroom/fleet/github-token`.
- `CHATROOM_GITHUB_TOKEN_FILE` carries the mount path. The environment never
  carries the value.
- The in-container daemon reads the file before it starts any child. If the
  mount still looks empty or unreadable, it retries for up to five seconds,
  then warns and runs without a token. It sets `GH_TOKEN` and `GITHUB_TOKEN` on
  its own environment with the same value.
  Every descendant inherits both variables. The daemon writes one presence line
  to its log. The line names both variables and never the value.
- A child that runs `gh` or `git` then authenticates without an interactive
  login. The image installs both tools: `git` from Debian and a pinned `gh`
  release, checked against a per-architecture SHA-256.
- Delete removes the host token file. A failed create removes it during
  rollback.
- The machine keeps the token it received. There is no rotation, refresh or
  reissue after create.

### Retired backend writes

- The host no longer writes ephemeral identity or state. The slice 2 upsert and
  state helpers, the outbox heartbeat and `machines.writeEphemeralMachine` are
  gone.
- The fleet state file remains the host's own record of its containers. It is
  not a backend source of truth for an ephemeral row.
- The backend row now projects `fleet.image` and `fleet.createdAt` from the
  registration. The card package replaces the old fleet-state and sync fields
  with the daemon status and last seen.

### Revocation and the host-lost limit

- A host delete revokes every credential for the machine in the tombstone
  transaction. A replayed token is rejected on the next call.
- Revoking the delegating host `cliSessions` row revokes every credential that
  session minted. The cascade is bounded by the number of machines that session
  created.
- Revocation is a patch, not a delete: a repeat revoke is idempotent and
  auditable. The machine purge removes the row later.
- Host loss limit: if the host is lost before it can delete, the credential
  keeps working until the user revokes the delegating host session or the
  90-day cleanup deletes the row. There is no credential management page in
  this slice.
- `chatroom auth logout` revokes the calling `cliSessions` row and every machine
  credential it minted. Logout needs a reachable backend: when the call fails it
  keeps the local session and exits 1 so the user can retry.
- `cliAuth.listUserSessions` and `cliAuth.revokeSession` are the backend API for a
  future webapp session list. No session list or revoke UI exists in this slice.

### Outbox

- The outbox is `~/.chatroom/fleets/<urlHash>/outbox/`, with one JSON file per machine id,
  mode `0600` in a directory with mode `0700`.
- A file holds one pending delete and its retry state. Slice 2 upsert files are
  not read; the current on-disk version is 2.
- A write is atomic: a temp file then a rename. A crash never leaves a
  half-written entry.
- The fleet daemon drains the outbox on boot, after an enqueue, every 30
  seconds, and within five seconds on shutdown.
- A delivery removes its entry only when the file still holds the entry that was
  sent. An in-flight delete therefore cannot erase a newer delete.
- A retryable failure keeps the entry and backs off from one second to a
  five-minute cap. A permanent conflict, such as a type conflict or a foreign
  owner, drops the entry and logs one warning. A missing session is retryable.
- The outbox contains no credential value. It carries only machine id, backend
  URL and retry metadata.

### Offline and recovery rules

- Create with an unreachable backend exits 1 and starts no container.
- A credential rejection at registration exits 1, removes the container and
  revokes the credential.
- After a successful create, a backend outage leaves the machine running. Its
  daemon retries with backoff from one second to a 60-second cap and recovers
  without host action.
- A revoked credential makes the container daemon stop retrying and exit
  non-zero. A machine that is being deleted exits 0.
- A stopped or removed container makes the row read offline after the heartbeat
  timeout. The row stays until the host deletes it.
- A delete with an unreachable backend still exits 0. The row disappears on the
  next successful drain.
- A pending entry survives a daemon restart and a host reboot.
- If the host state file is lost, the list keeps the last known rows. A later
  host delete still removes the row, because delete resolves the runtime id
  from Docker and queues the delete even with no local record.
- Slice 2 cleanup limitation: a slice 2 row that never starts the daemon has no
  capability row. The 90-day capability scan cannot see it, so it stays until
  the host deletes it. A live slice 3 row is covered by the capability scan,
  because `register` writes a capability row with `lastSeenAt`.

## Backend-triggered start requests (slice 4)

One authenticated mutation accepts a start request. It starts nothing
synchronously. It inserts a `queued` row with six `pending` steps and returns
the request id. A connected host of the owner claims the request over its own
session, runs the same create core as `chatroom ephemeral machine create`, and
writes the steps and one terminal outcome. One query by request id returns the
record for the UI. It omits the claim session id, because a stored session
authenticates as a bearer token.

### Tables

- `chatroom_ephemeralStartRequests` holds one attempt to start one machine. It
  carries the owner, the caller idempotency key, the status, the six steps, the
  attempt count, the claim, the lease, the queue and run deadlines, the machine
  id once a container exists, the terminal outcome and the retention time.
- `chatroom_fleetHosts` holds one presence row per owner and stable fleet id.
  It is host state. It is never written to `chatroom_machines`,
  `chatroom_machineStatus` or `chatroom_machineLiveness`.
- The request table has a top-level `machineId`, so `MACHINE_SCOPED_TABLES`
  covers it. Machine delete removes its requests in the tombstone transaction.

### Statuses and steps

- A request is `queued`, `claimed`, `running`, `ready`, `failed` or
  `timed_out`. `ready`, `failed` and `timed_out` are terminal.
- The six steps are, in order: claim a host; prepare the image; mint and
  deliver credentials; create and start the machine; open the command channel;
  register the daemon. A step is `pending`, `running`, `succeeded`, `failed` or
  `skipped`.
- Steps move forward only. A step that already failed or was skipped never
  changes again. Step 3 covers the container create because the machine id is
  the Docker id and must exist before the credential mint. Step 4 covers the
  container start. No two steps are ever `running`.
- `ready` is accepted only when all six steps succeeded and a machine id is
  present. A repeated terminal call returns `ignored` and changes nothing.

### Claim, lease and deadlines

- Only a host authenticated as the owning user can claim. A request is never
  visible to another user. The first eligible host wins and the row names it.
- A claim sets `claimed`, the host id and name, the attempt count, a two-minute
  lease, a ten-minute run deadline and step 1 `succeeded`.
- A claimed host renews the lease every 30 seconds. `renew` extends only the
  lease and clamps it to the run deadline. It never moves the run deadline.
- A lease that expires before three attempts returns the request to `queued`
  and keeps the attempt count. The next claim increments it. At three attempts
  the request fails with `host-lost`.
- A queued request that no host claims in five minutes becomes `timed_out` with
  `no-host`. A claimed request that does not finish within ten minutes becomes
  `timed_out` with `setup-timeout` and never requeues.
- The run deadline is checked before the lease in the sweep. At the run
  deadline both timestamps have passed, because `renew` clamps the lease. The
  run deadline must win, or `setup-timeout` would be unreachable.
- A run-deadline expiry is `setup-timeout`. A dead host is `host-lost`. A slow
  but live host is never reported as a dead host.

### Error categories and copy

The backend owns the user-facing copy. The host sends only a category and the
failed step. The nine categories are `no-host`, `host-lost`, `setup-timeout`,
`image-unavailable`, `docker-unavailable`, `credential-failed`,
`channel-failed`, `registration-failed` and `credential-revoked`. The backend
sweep writes the three time causes. The host never sends them. A rejected call
is a typed error and inserts no row. A host cannot fail the `claim-host` step,
because the claim itself records that step as succeeded.

### Presence, retention and cleanup

- A claim and a renew upsert the host presence row. An idle host writes at most
  once per ten seconds.
- A terminal request is kept for seven days, then the sweep deletes it. A request
  that a live setup still references is renewed instead, because the child derives
  its phase and its retry guard from it; it is deleted one window after the setup
  is deleted. A live request has no retention time and is never deleted.
- A presence row is removed one day after its host stops reporting.
- The sweep runs every minute. It takes a bounded batch per category and
  reschedules itself when a batch fills.
- A requeue or a swept terminal failure with a recorded machine id revokes that
  machine's credential. The revocation reasons are `start-request-lost` and
  `setup-timeout`.

### The CLI create path is unchanged

`chatroom ephemeral machine create` still returns after registration. It passes
no progress callback, writes no request row and reports failures in its own
output. The backend path passes a progress callback to the same create core.
The six steps are a projection of that one order.

### Known risks

- A killed host can leave a live container that no other host can see. The
  retry creates a second machine. The orphan is visible in that host's
  `machine list` as `orphaned` and is deletable after that daemon restarts.
- A host killed after the mint but before rollback can leave a credential with
  no machine row. The host reports the machine id at `container-created`, and
  the sweep revokes that credential on a requeue or a swept failure.

### Not in slice 4

- No UI screen, table, route or component.
- No cancel, host selection, priority, quota, retry-in-place, prewarm or
  pooling.
- No workload, chatroom, role, task or workspace binding.
- No change to the fleet channel, the probe credential or the machine
  credential rules.

## Orphan rule

- The daemon touches only Docker containers that carry both fleet labels:
  `dev.chatroom.fleet.managed=true` and `dev.chatroom.fleet.id=<fleet-id>`.
- A Docker container with this scope's fleet id but no record is `orphaned`.
  It stays addressable by its runtime id and it can be deleted.
- A lost or corrupt state file mints a new fleet id. The old containers keep
  the old id, so `machine list` cannot see them. Restore the state file, or
  remove those containers through Docker.
- The fleet never queries `dev.chatroom.managed=true`. The four retired
  breakout Docker containers on the development host use that key. They never
  appear in `list` and `delete` never removes them.
- A `daemon stop` marks records `stopped` and keeps them. A hard kill leaves
  records `running`; the next `daemon start` marks them `orphaned`.
- Slice 1 has no automatic sweeper. The user deletes orphans by hand.

## Security boundary

The channel has two legs:

1. The host CLI reaches the fleet daemon over an `AF_UNIX` socket at
   `~/.chatroom/fleets/<urlHash>/fleet.sock`. The socket file mode is `0600`.
2. The daemon reaches the machine over the Docker exec stream. The daemon
   starts every interaction.

The machine never dials the daemon. A bind-mounted Unix socket fails on macOS
because the socket lives in the macOS kernel and the Docker container runs in a
Linux VM. The measured failure is `ECONNREFUSED`. The two-leg design opens no
listening network socket, which is stronger than "no listener on an interface".
Slice 2 added one outbound Convex client in the fleet daemon. Slice 3 adds one
outbound Convex client in each container. Both connect to the configured
backend; no process listens for an inbound connection.

- No command prints a fleet listening port. `daemon status` names the
  configured backend URL, which can carry a port for a local deployment.
- No command, error or JSON output contains a credential value.
- The host mints one probe credential per machine. The value is 32 random bytes
  as base64url. The host file is
  `~/.chatroom/fleets/<urlHash>/credentials/<credential-id>.token` with mode `0600`, in a
  directory with mode `0700`.
- The host also writes the minted backend token to
  `~/.chatroom/fleets/<urlHash>/credentials/<credential-id>.auth-token` with mode `0600`,
  in the same directory.
- When the host read succeeds, the host also writes the GitHub token to
  `~/.chatroom/fleets/<urlHash>/credentials/<token-id>.github-token` with mode `0600`, in
  the same directory.
- Measured: Docker accepts a bind mount whose host source is missing at
  `create` time, then creates a directory at that source on `start`. The
  daemon therefore creates every credential path as an empty owner-only file
  before `create`, writes every value into those same files between `create`
  and `start`, and refuses to start the Docker container unless every path is a
  regular file. The in-place write keeps the inodes that Docker bound.
- The daemon mounts the files read-only at `/run/chatroom/fleet/credential`,
  `/run/chatroom/fleet/auth-token` and `/run/chatroom/fleet/github-token`. It
  mounts the GitHub token file only when the host read succeeded. It never
  passes a value through an environment variable, the image, argv or a log line.
- The container environment carries only non-secret values: the mapped backend
  URL, the fleet image, the creation time, the machine credential file path and,
  when present, the GitHub token file path.
- The probe inside the machine reads the probe file and returns the value. The
  daemon compares that value with the file it minted. A wrong value is a
  rejected handshake.
- The container daemon reads the auth file and sends the value as `sessionId`
  to the six allowlisted machine endpoints. The backend hashes it and binds it
  to the requested machine id.
- The container daemon reads the GitHub token file before it starts any child,
  retrying while a fresh mount still looks empty. It sets `GH_TOKEN` and
  `GITHUB_TOKEN` on its own environment, so every descendant inherits both.
- Deleting a machine removes every host credential file and revokes the backend
  machine credential. A copy left inside a deleted Docker container matches no
  active credential.
- A machine cannot start an action on any fleet record. Only a host CLI
  request, carried by the daemon, changes fleet state.
- The Docker API is root-equivalent. Slice 1 already needs that API to create
  machines, so the exec leg adds no new privilege.

## Failure causes

Every failure uses the standard `❌` message and one `💡` suggestion.

| Cause                  | Meaning                                                                 |
| ---------------------- | ----------------------------------------------------------------------- |
| `docker-unavailable`   | No Docker socket, or Docker is not running                              |
| `docker-socket-denied` | The Docker socket is not permitted for this user                        |
| `docker-api-error`     | Docker answered with an error status                                    |
| `image-missing`        | The image is still absent after a download attempt                      |
| `image-pull-failed`    | The download failed, timed out, was denied, or had no matching platform |
| `unknown-machine`      | No fleet machine matches the id                                         |
| `machine-stopped`      | The ephemeral machine is not running                                    |
| `handshake-timeout`    | The in-machine CLI did not answer in time                               |
| `rejected-handshake`   | The probe answered with a different or missing credential               |
| `daemon-not-running`   | The fleet channel is absent or not answering                            |
| `state-unreadable`     | A credential file or the state file cannot be used                      |
| `backend-unavailable`  | The backend is unreachable, or the URL or session is bad                |
| `registration-timeout` | The in-machine daemon did not register in time                          |
| `protocol-error`       | A request or response line is malformed                                 |

A TCP Docker endpoint never prints its authority. The message names the
endpoint source instead: "the Docker endpoint from `DOCKER_HOST`", "the Docker
endpoint from the active Docker context", or "the default Docker endpoint".

## Fleet image

The fleet image reference is:

```text
ghcr.io/conradkoh/chatroom-ephemeral:<version>
```

The tag is the CLI version from `packages/cli/package.json`. A machine runs
the CLI that its host runs. `list` shows each machine's tag, so a stale image
is visible.

### Publish workflow

`.github/workflows/publish-fleet-image.yml` publishes the image. It runs on
every push to `master`.

1. It reads the CLI version.
2. It logs in to GHCR with `GITHUB_TOKEN`.
3. It skips the build when the version tag already exists.
4. It builds one `linux/amd64` and `linux/arm64` manifest.

The job fails closed when the registry answer is unknown, so it never
overwrites a version tag. A registry answer of `denied` means the package does
not exist yet, so the gate reads it as absent and the first publish can create
the package. A new CLI version publishes a new image. A master push without a
version bump publishes nothing. A concurrency group serializes master runs, so
two runs never race on one tag.

GitHub creates the first package as private. A repository admin changes the
visibility to public once, after the first publish, so a host pulls without a
login. Until then, run `docker login ghcr.io` on every host.

### Pull and offline build

The host pulls the exact reference during step 2 (`prepare-image`) when the
image is absent. The pull has a six-minute cap. Docker keeps completed layers,
so a retry resumes from the cache.

A failed pull reports `image-pull-failed`. The backend shows the fixed copy for
category `image-unavailable`.

A host without network access can build the same reference locally:

```bash
pnpm --filter chatroom-cli ephemeral:image
```

The build runs `publish:prepare`, copies the tarball into
`packages/cli/.ephemeral-image/`, and builds the canonical reference for the
host architecture. A later create sees the local image and skips the pull.

## Experiment success condition

Run both host families. A pass on one family does not prove the other.

```bash
pnpm --filter chatroom-cli proof:ephemeral
```

The proof uses a temporary HOME and a CLI session for the local Convex
development deployment, so it needs that deployment and Docker. It never
touches the developer's login or fleet state.

The macOS run passes when all of these hold:

1. One `machine daemon start` starts one main daemon and one fleet daemon for
   its Convex URL.
2. Two URLs run two fleets with separate state roots, fleet ids, sockets and
   presence rows.
3. Two parallel `machine create` calls produce two machines. Each create is
   confirmed by its own handshake.
4. `machine list --format=json` parses and contains exactly those two machine
   ids.
5. `machine ping` on each id returns a version and a round trip.
6. `machine delete` on each id leaves an empty fleet. `docker ps -a` filtered by
   `dev.chatroom.fleet.managed=true` is empty.
7. After `daemon stop` and `daemon start`, leftover machines appear as
   `stopped` or `orphaned`, and every one still deletes.
8. No command output contains a credential value or a fleet listening port.
   The backend URL in `daemon status` is the only allowed host-and-port value.
9. The four legacy breakout Docker containers are unchanged.

The Linux run uses the same sequence on rootful Docker Engine. It is a release
gate. It is unverified in this slice.

### Authentication proof (slice 3)

Run this against the local Convex development deployment on
`127.0.0.1:3210` and Docker through OrbStack:

```bash
pnpm --filter chatroom-cli proof:ephemeral-auth
```

The proof uses a temporary HOME and an anonymous session, so it never touches
the developer's login or fleet. It passes when all of these hold:

1. `daemon start` and `machine create` return only after the in-machine daemon
   registered. The command prints the machine id.
2. Exactly one row exists with `type: 'ephemeral'`, the fleet image and a
   creation time, and `getDaemonStatus` reports it online.
3. Exactly one capability row and one online status row exist for the id.
4. The minted token appears in no command output, container environment or
   container config.
5. The GitHub token arrives as one read-only mount from an owner-only host
   file. The container environment carries only its path. The proof uses a
   proof-only `gh` shim, so it never reads the developer's GitHub token.
6. The daemon reports that child processes inherit `GH_TOKEN` and
   `GITHUB_TOKEN`. The container log contains no token value.
7. `docker restart` keeps one row and the machine returns online.
8. `machine delete` removes the row, writes a tombstone with
   `initiatedBy: user` and removes the host GitHub token file.
9. Replaying the deleted credential returns `NOT_AUTHENTICATED`.
10. No ephemeral row remains for the proof user.

The proof needs the local backend to be reachable from the container through
`host.docker.internal`. A failure there is a real finding, not a flake.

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

5. Start the daemon once so any queued backend delete drains, then stop it:

   ```bash
   chatroom ephemeral daemon start
   chatroom ephemeral daemon stop
   ```

6. Remove the scoped fleet directory only after every Docker container is gone.
   This removes the state file, the socket, the log, the outbox and any
   leftover credentials:

   ```bash
   rm -rf ~/.chatroom/fleets/<urlHash>
   ```

   A retired legacy root keeps its files for manual recovery. Delete it by hand
   when it is no longer needed.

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

# Slice 3 authentication proof; needs the local Convex development deployment and Docker
pnpm --filter chatroom-cli proof:ephemeral-auth

# Slice 4 start-request proof; needs the local Convex development deployment and Docker
pnpm --filter chatroom-cli proof:ephemeral-start-request
```

## Limits of slices 1 to 4

- One fleet per main daemon, scoped to its Convex URL. Two URLs on one host run
  two fleets.
- HTTPS remotes are the supported credential path, through the host `gh` login.
  The container receives no SSH key, and no key or passphrase is forwarded.
- The in-container daemon is reduced. It runs no agent, workspace, file, git,
  folder, task-inbox, local-web or outbox subsystem.
- No credential rotation, expiry, manual reissue or management page. A
  credential lives until the machine is deleted or its host session is revoked.
- The host GitHub token has no rotation, refresh or management command. A
  machine keeps the token it received until the machine is deleted. The backend
  never sees or revokes it.
- The image installs `git` and a pinned `gh`, so a container-side `git` or `gh`
  call works. The GitHub token is exposed to the in-container daemon and the
  host agent plane authenticates through the copy's `gh` credential helper.
- No `--format=json` for `ping` and `delete`. Exit codes carry the result.
- No user-supplied image, volume, bind mount or file copy.
- No backend-initiated delete, start, stop or shell on the host.
- No new machine control, route, tab or filter in the webapp.
- No start-request UI in slice 4. The contract, steps, states and copy are
  ready for the UI, but no screen is built.
- No cancel, host selection, priority, quota, retry-in-place, prewarm or
  pooling for a start request. A retry is a new request with a new key.
- No export, import, project roots, repositories, backups, harness chips or
  usage for an ephemeral machine.
- No alert when a machine goes offline or its credential is revoked.
- No native Linux local-backend support. The mapping to `host.docker.internal`
  is unverified on rootful Linux and must stay unclaimed there.
- A slice 2 row that never registers has no capability row and no writer. Only
  a host delete removes it.
- Host loss limit: a lost host leaves a working credential until the user
  revokes the delegating host session or the 90-day cleanup removes the row.
