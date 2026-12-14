# Ephemeral chatrooms

An ephemeral chatroom is a disposable child of a main chatroom. It has its own
ephemeral machine and a copy of the parent workspace, and it uses the parent's
backlog. The user deletes it when the work is done.

This page records the backend contract, the host behaviour, and the webapp
surfaces. The "New Ephemeral Chatroom" palette row creates the child. At 1024px
and wider, the nested sidebar row shows each child phase and its actions. Below
1024px the listing sidebar is hidden, so a **main** chatroom's name menu offers
**View Ephemeral Chatrooms**. A child cannot be a parent, so a child's menu
omits that entry. The entry opens a bottom sheet with the same rows, phases and
actions. The sheet shows loading, empty and error states, and its header and
`Close` button stay in every state. Its `Try again` button retries the read
without a reload. A viewport that grows past 1024px closes the sheet. The
machine fleet itself is described in
[ephemeral-machine-fleet.md](ephemeral-machine-fleet.md).

## The chatroom row

`chatroom_rooms.type` is optional and has two values: `main` and `ephemeral`.
An absent value means `main`. Every new chatroom writes a value. One
idempotent migration (`migrations:backfillChatroomRoomType`) sets `main` on old
rows and never overwrites a value. A later slice makes the field mandatory.

An ephemeral row carries `parentChatroomId` and names exactly one owned `main`
chatroom. A main row never carries the field. Nesting is one level: an
ephemeral chatroom cannot be a parent, and a chatroom's type never changes.

## Listing and the parent query

`chatrooms.listByUser` and `chatrooms.listByUserWithStatus` return main
chatrooms only. Each item carries its normalized `type`, so a consumer can tell
the two kinds apart without a second query.

`chatrooms.listEphemeralChildren({ parentChatroomId })` returns one parent's
children newest first. Each child carries its name, the derived phase, the
machine id, the failure category and step when there is one, the delete reason
when there is one, the credential warning code when there is one, and
`missingParent`.

The phase is derived at read time and never stored:

| Fact                                         | Phase           |
| -------------------------------------------- | --------------- |
| no request, or a queued request, and no copy | `preparing`     |
| a claimed or running request with no copy    | `preparing`     |
| a claimed or running request with a copy     | `starting`      |
| a ready request with a copy                  | `ready`         |
| a failed or timed-out request                | `failed`        |
| `deleteState` is `requested` or `claimed`    | `deleting`      |
| `deleteState` is `failed`                    | `delete-failed` |

Setup churn lives in `chatroom_ephemeralSetups`, so the app-wide listing is
invalidated only when a chatroom row is created or deleted.

## Eligibility

`chatrooms.getEphemeralEligibility` answers one question: can this parent start
a child now? It is eligible only when all five hold:

1. the parent exists, is owned by the caller, and is `main`;
2. its primary workspace is active;
3. a fresh fleet host of the caller advertises that workspace's machine;
4. that machine reports Docker as available;
5. the fleet host can be named as the request target.

Each refusal names one reason: `not-main`, `workspace-missing`, `host-offline`,
`host-unbound`, `docker-unknown` or `docker-unavailable`. Absent Docker
availability is unknown, not unavailable.

A machine reports `dockerAvailable` and `dockerCheckedAt` with its capability
report. The fleet host stores `servedMachineId` on its presence row.

## Create and retry

`chatrooms.createEphemeralChatroom({ parentChatroomId, idempotencyKey })`
writes the child, its setup row and a targeted start request in one
transaction. It returns `{ chatroomId, startRequestId }` at once; readiness
takes minutes and is watched through the request.

The same `(user, idempotencyKey)` returns the stored ids and writes nothing. A
different key creates a second child. A missing, foreign or ephemeral parent is
rejected before any write.

`chatrooms.retryEphemeralChatroom({ chatroomId })` starts one new request for
the same child. A child that is not `failed` returns its current request id and
creates nothing. A retry clears the copy facts and the credential warning, so
the phase returns to `preparing` and no stale warning describes the new attempt.

## Credential warning

The host reports one non-blocking setup warning as a code. It never sends text.
The backend stores the code on the setup row and the row copy lives in the
webapp.

| Code                 | Meaning                                              |
| -------------------- | ---------------------------------------------------- |
| `git-missing`        | the host has no `git`, so the copy has no repository |
| `gh-missing`         | the host has no GitHub CLI                           |
| `gh-unauthenticated` | the host GitHub CLI is not signed in                 |
| `gh-check-failed`    | the host could not read or use its GitHub sign-in    |

`chatrooms.writeEphemeralCredentialWarning({ chatroomId, warning })` is
host-only. A setup that is already gone makes the call a no-op. An absent code
clears the field. `deliver-credentials` still reports `succeeded`: the step gates
the machine start, and a machine without a token is still usable.

The priority is fixed, because one field holds one code: a skipped repository
reports `git-missing`, otherwise a failed token read reports its code, otherwise
a credential-helper write that did not apply reports `gh-check-failed`, otherwise
there is no warning.

The nested row shows one muted line for a `starting` or `ready` child. A failed
or delete-failed child shows its own failure line and never the warning, so a row
never carries two lines.

## Team inheritance

A new child starts with its parent's active team. The create call writes the
child's team assignment in the same transaction as the chatroom row, so a failed
create writes no team. For a custom or imported parent, the child copies the
parent's deprecated `teamRoles` and `teamEntryPoint` fields. A preset parent
resolves its own roles, so a preset child keeps those fields absent.

A parent with no active team yields the default preset, `trio-v2`. A parent row
that is absent yields the same default. One additive migration,
`migrations:backfillEphemeralChatroomTeams`, gives an existing child the same
team. An assigned child is skipped, so a rerun changes nothing.

The copy is a one-time snapshot. A later team switch in the parent does not
change the child. The user can switch the child's team directly.

The team picker marks only the team assigned to the room. An unassigned room
shows `Select team` and marks no option, so one click selects a team.

## The workspace copy

The target host copies the parent's primary workspace directory. The source is
the parent directory; the destination is
`~/.chatroom/fleets/<urlHash>/workspaces/<chatroomId>`.

When `git` is available and the source is a work tree, the copy lists the
working tree with `git ls-files --cached --others --exclude-standard`. It copies
tracked, modified and untracked files, so ignored files, `node_modules` and
build output never travel on that path. When git is unavailable or the source is
not a work tree, a recursive copy copies every file except `.git` and
`node_modules`; an ignored file therefore travels on that path.

After the working tree, the copy copies the source `.git` directory once. The
child therefore has a repository with the parent's remotes, refs, index and
object database, and `git status`, `git remote -v` and `git push` work in the
child. Three guards keep the child away from the parent repository:

- A `.git` file or symlink names a git directory outside the work tree. The copy
  is skipped. A linked-worktree or submodule parent produces a child with no
  repository. The host writes one diagnostic line for the skipped repository,
  because no warning code names this case.
- A `core.worktree` value moves the work tree outside `.git`. The copy is
  skipped.
- A host without `git` cannot answer the probe. The copy is skipped and the host
  reports `git-missing`.

The `.git` copy leaves out stale process state and pointers to another object
store: `index.lock`, `gc.pid`, `shallow.lock`, `objects/info/alternates` and
`worktrees`.

The copy also holds no symbolic link. A link inside the parent `.git` is
replaced by its content, so a link to a shared object store or hooks directory
cannot resolve outside the copy. A broken link is left out, and the host writes
one diagnostic. An absolute or home-relative `core.hooksPath` value is dropped,
so a hook cannot run outside the copy.

The `.git` copy is not transactional. A commit that runs in the parent during
the copy can produce an inconsistent child repository. A retry replaces the
whole target.

When the copy carries a repository and the host token read succeeds, the copy
names the host GitHub CLI as its HTTPS credential helper:

```
credential.helper = !gh auth git-credential
```

Git asks the host `gh` for a credential, so no token value enters an agent
process, an agent log or the backend. A missing or unsigned-in host `gh` leaves
the helper unset and writes one setup warning. The whole object database is
copied once per child, so a large history pays that cost on the first create.

The destination is always replaced, never appended. A missing source fails with
`workspace-missing`; a failed copy fails with `workspace-copy-failed`. Neither
category names a failed machine step. A failed copy removes the temporary
folder and creates no container.

The host reports the finished copy with
`chatrooms.writeEphemeralWorkspaceCopied`. The report carries the absolute host
path of the copy. The backend registers that path as the child's primary
workspace on the source machine, so the chatroom is usable without a manual
setup step. A retried report keeps one workspace and one selection. The phase
moves from `preparing` to `starting` only after that write.

A report that cannot register the workspace still records the copy. This happens
when the source machine row is gone or the path is unusable. The mutation writes
one warning to the backend log, and the chatroom then needs a manual workspace
step.

## The machine mount

The copied directory is the machine's only host directory mount. It is mounted
read-write at `/workspace`. The probe credential, the machine credential and the
host GitHub token remain read-only file mounts.

In this slice the container runs a reduced daemon. It starts no agent, workspace,
file or git stack. The child's agents run on the source machine, in the host copy
at `~/.chatroom/fleets/<urlHash>/workspaces/<chatroomId>`. The copy report registers that
machine and path as the child's primary workspace. A later slice decides whether
the agents run inside the container.

The copied repository and the credential helper therefore serve the host plane,
which is where `git` runs. The image installs `git` and `gh`, so the same folder
is usable from inside the container and a later plane move starts from a working
image. The host credential path is the supported one: a host `gh auth login`
reaches HTTPS remotes. SSH keys stay on the host and are not forwarded.

The copy work and the machine use one folder per chatroom. Nothing mounts the
parent directory, so work in the child cannot change the parent's files.

## The start request

The slice 4 request gains an optional `targetHostId`. The workspace host is the
target, so a host without the source cannot claim the request. A request with no
target keeps the any-host claim. The claim reads a bounded batch and picks the
first request that is untargeted or targeted to it.

The claim returned to the host also carries the setup facts: the chatroom id and
the source machine and directory. That is how the host copies the right
workspace without a workload field on the request row.

The six machine steps and the nine machine categories are unchanged. Slice 5
adds only the two workspace categories.

## Backlog inheritance

An ephemeral chatroom has no backlog rows.

`requireBacklogChatroom` resolves the addressed chatroom to its parent before
any read or write. Every backlog handler uses it, so the single-row rule holds
by construction: no `chatroom_backlog` row stores an ephemeral chatroom id.
The caller may address the child, and access is checked on both the child and
the parent.

## Delete

Deleting a child is host-pulled. No backend-to-host control path is added.

1. `chatrooms.deleteEphemeralChatroom({ chatroomId })` checks the owner and the
   type.
2. A setup that no host ever claimed and that has no machine deletes at once.
3. Otherwise the mutation sets `deleteState: requested`, the target host, the
   request time and a zero attempt count. The child phase reads `deleting`.
4. The fleet daemon claims the delete before any start request. A claim sets
   `claimed`, records the claiming host and takes a two-minute lease. The
   recorded host is the only host that can acknowledge or fail the delete.
5. The host runs the existing `deleteMachine` (container, credential files and
   record), removes the chatroom temp folder, then acknowledges.
6. `chatrooms.writeEphemeralDeleteAcknowledged` runs the machine delete again
   (idempotent) and deletes the setup, primary selection, workspace rows and
   chatroom row in one transaction.

A container that is already gone is a success. A host failure records
`deleteState: failed` with a reason, and the phase reads `delete-failed`. A
repeat delete call returns the current state; on a failed delete it is the
explicit user retry that resets the state, including the target host. The next
host to claim the retried delete becomes the recorded holder. A lost lease
requeues the delete; at three lost claims it fails with `host-lost`. A requested
delete that no host claims within five minutes fails with `host-offline`.

A confirmed delete moves focus after the confirm dialog closes: the sidebar moves
it to the parent row, and the sheet moves it to `Close`. The row hands that
target to the dialog as its final focus, and only a confirmed delete redirects
the dialog's own restore.

The host CLI `chatroom ephemeral machine delete` remains the offline escape
hatch.

## Parent delete

A parent delete never cascades. The children keep their rows and report
`missingParent: true`. Each child can still be deleted, and its delete does not
read the parent row.

## Local checks

```bash
pnpm --filter backend test
pnpm --filter chatroom-cli test
pnpm typecheck
pnpm --filter chatroom-cli proof:ephemeral-chatroom
```

The proof needs the local Convex deployment (pushed by the dev watcher), Docker,
the fleet image and the fleet daemon. It uses a temporary HOME and an anonymous
session.

When a main daemon runs, it starts the fleet daemon with its own backend URL.
Use the manual command only for a standalone fleet with no main daemon:

```bash
CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom ephemeral daemon start
```
