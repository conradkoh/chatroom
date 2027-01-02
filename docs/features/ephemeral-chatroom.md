# Ephemeral chatrooms

An ephemeral chatroom is a disposable child of a main chatroom. It has a copy
of the parent workspace on the workspace host, and it uses the parent's
backlog. The source machine daemon runs the child's agents in that copied
workspace. Setup is host-only: it needs no Docker, image, container or machine
credential. Completion retires the copied workspace and keeps the chatroom history.

This page records the backend contract, the host behaviour, and the webapp
surfaces. At 1024px
and wider, the nested sidebar row shows each child phase and its actions. Below
1024px the listing sidebar is hidden, so a **main** chatroom's name menu offers
**View Ephemeral Chatrooms**. A child cannot be a parent, so a child's menu
omits that entry. The entry opens a bottom sheet with the same rows, phases and
actions. The sheet shows loading, empty and error states, and its header and
`Close` button stay in every state. Its `Try again` button retries the read
without a reload. A viewport that grows past 1024px closes the sheet.

Below 1024px the name menu also offers **New Ephemeral Chatroom**, directly
above **View Ephemeral Chatrooms**, and a child chatroom's menu offers it too.
The sheet footer holds a second **New Ephemeral Chatroom** button in every
sheet state. The title menu item hides on desktop, while the eligibility read
loads, and when the read returns `not-main`. Both controls disable with the
reason line when the parent has no workspace, the host is offline, or the host
is unbound.

On `/app`, the primary **New Ephemeral Chatroom** entry is each active main
chatroom's "Chatroom actions" menu in card view and table view, at every
viewport, including 1024px and wider. The menu item is absent while the
eligibility read loads and when the read returns `not-main`. It disables with
the reason line when the parent has no workspace, the host is offline, or the
host is unbound. Completed chatrooms have no actions menu and no item. Nested
ephemeral child rows have no item. The item opens the same dialog on `/app` for
the chosen chatroom and does not open the chatroom. On success the dialog closes
and the browser opens the new child at `/app/chatroom?id=<chatroomId>`. Cancel,
Escape, a backdrop click and the header `Close` button discard the text, do not
create a chatroom, and return focus to the source card's or row's "Chatroom
actions" trigger (or to the listing search input when that trigger is gone).

The "New Ephemeral Chatroom" palette row appears in a main chatroom and in an
owned ephemeral chatroom whose main parent exists. From an ephemeral chatroom,
the dialog targets that chatroom's main parent. Its three refusal lines
describe the main parent. Attachments upload to the main parent workspace
before the create call, so the copied workspace contains them. The dialog has a
message input with focus on open, the composer's `File` and `Sketch`
attachments, paste, and drop. Submit with empty text and no attachments
creates the child with no first message, as before. Submit with text passes
`firstMessage` to the create call. From a main chatroom, the child's parent is
that chatroom. From an ephemeral chatroom, the child is a sibling under the
main parent. The title menu item, the sheet footer button and the palette row
all open the same dialog. On success the dialog closes and the browser opens
the new child at `/app/chatroom?id=<chatroomId>`, with or without a first
message. The first message arrives when setup becomes ready. Cancel, Escape, a
backdrop click and the header `Close` button return focus to the parent
composer. They also discard the text and the upload rows.

## The chatroom row

`chatroom_rooms.type` is optional and has two values: `main` and `ephemeral`.
An absent value means `main`. Every new chatroom writes a value. One
idempotent migration (`migrations:backfillChatroomRoomType`) sets `main` on old
rows and never overwrites a value. A later slice makes the field mandatory.

An ephemeral row carries `parentChatroomId` and names exactly one owned `main`
chatroom. A main row never carries the field. Nesting is one level: an
ephemeral chatroom cannot be a parent, and a chatroom's type never changes.

`chatroom_rooms.sensitive` is an optional owner-set boolean. An absent value
reads false, so existing rows need no backfill. The field has no index, and no
migration writes it. It stays on the row when the chatroom completes.
`chatrooms.setSensitive({ chatroomId, sensitive })` is the one writer. It stores
the exact boolean on a main or ephemeral row, and a repeat with the same value
keeps the stored value. An invalid session fails with `AUTH_FAILED`. A
non-owner or a missing room fails with `ACCESS_DENIED`. A failed call writes
nothing.

## Listing and the parent query

`chatrooms.listByUser` and `chatrooms.listByUserWithStatus` return main
chatrooms only. Each item carries its normalized `type` and the optional
`sensitive` mark, so a consumer can tell the two kinds apart without a second
query. The webapp listing normalizes the mark to the boolean
`ChatroomListingItem.sensitive`; an absent value reads false.

`chatrooms.listByUser` also returns each main row with optional `branch`,
`rememberedBranch`, and `defaultBranch`. The shared `readPrimaryWorkspaceBranch`
rule in
`services/backend/src/domain/usecase/workspace/read-primary-workspace-branch.ts`
resolves the branch facts of the main room's own primary workspace for a main
room and a child. `branch` is the live head branch, `rememberedBranch` is the
last non-resting branch the server recorded on a head write, and `defaultBranch`
is the repository default branch the daemon reported from the local remote HEAD.
Each field is omitted when absent or blank; `branch` is also omitted when the
room has no active workspace or the head row is missing or not available. The raw
value `'HEAD'` means a detached head. The head row stores `rememberedBranch` and
`defaultBranch` as optional fields; no migration and no backfill run.
`listByUserWithStatus` keeps its current shape and carries no branch fields.

`chatrooms.listEphemeralChildren({ parentChatroomId })` returns one parent's
children newest first. Each child carries its name, optional `branch`,
`rememberedBranch`, and `defaultBranch`, the derived phase, the failure category and step when there is one, the delete
reason when there is one, the credential warning code when there is one,
`missingParent`, `completed`, the deprecated `archived` alias with the same value, `hasUnread`, `sensitive`, `effectiveSensitive`, and
optional `cleanupState`. A legacy `machineId` on an old setup row may still be
present until Phase 2.

Each child carries its own `sensitive` mark and the derived
`effectiveSensitive` value. The effective value is the child's own mark OR its
parent main chatroom's mark, computed at read time; nothing stores it. The
create path does not copy `sensitive` from the parent. Clearing the parent mark
leaves the child's own mark unchanged.

`chatrooms.listOwnedEphemeralChildren()` returns every ephemeral child the
caller owns, newest first. Each row is the `listEphemeralChildren` child view
plus `parentChatroomId`. One read serves the `/app` listing and the Cmd K
switcher, so neither surface subscribes once per parent. The read also finds
children of a deleted parent, so it can show `missingParent` and offer delete.

`branch`, `rememberedBranch`, and `defaultBranch` are the branch facts of the
child's own primary workspace. The read resolves the primary workspace and reads
`chatroom_workspaceGitHead` for its machine and directory. Each field is omitted
when absent or blank; `branch` is also omitted when the child has no active
workspace or the head row is missing or not available. The raw value `'HEAD'`
means a detached head. The read never falls back to the parent workspace.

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

Setup churn stays in `chatroom_ephemeralSetups`. Creating, completing, or deleting
a chatroom changes the room row.

## Task-completion notifications

Ephemeral children use the same task-completion browser notification and sound
as main chatrooms. A chatroom is **done** when it has no current task
(`pending`, `acknowledged`, `in_progress`) and no queued message. This matches
the agent sidebar Current and Queued sections and the backend
`isWorkQueueEmpty` rule. The listing context joins `hasUnreadHandoff` and
`handoffEventAt` from `chatrooms.listUnreadStatus` onto owned children and
exposes one combined handoff target list to the global listener
(`GlobalNotificationListener` through `useGlobalHandoffNotification`). The
global listener is the single delivery owner: it delivers one notification for
each done event, main or ephemeral, including the open chatroom, and plays the
notification sound.
`ConversationPanel` does not deliver a notification or a sound, and the
per-chatroom message watcher (`useHandoffNotification`) is deleted. If the
owned-child read fails, main-room notifications continue.

- **Done-event rule.** Agent work records one done event when it moves the
  chatroom into the done state: a daemon task completion that empties the work
  queue, and a handoff-to-user with an empty queue. A pending handoff resolved
  by the same completion is one event. An owner action that empties the work
  queue (delete, force-complete, or close all acknowledged) records no done
  event; a pending handoff it resolves still notifies.
- **Visible-tab rule.** Tab visibility does not suppress a notification. A done
  event notifies and plays the sound on a hidden tab and on a visible tab,
  including the open visible chatroom.
- **Repeat-event rule.** `handoffEventAt` is the per-chatroom done event marker.
  Each done event advances the marker, so a repeat event while the previous
  event is still unread notifies and plays the sound again. The 3000 ms
  per-tag throttle delays a notification and never discards it.
- **Page-load rule.** The listener records page start when it mounts. A marker
  at or before page start does not notify, so an already-unread chatroom on
  page load stays quiet. A marker after page start notifies once, also before
  the first listing snapshot arrives.
- **Mark-as-read rule.** A read action clears the unread indicator only. It
  keeps a pending handoff and the done event marker, so the queue-empty resolve
  still notifies.
- **Blocked-notification notice.** `showNotification` posts to the service
  worker only when `Notification.permission` is `granted` and a controller
  exists. It uses the window `Notification` fallback when permission is
  granted and no controller exists. It plays the sound for every delivered
  notification, including when the browser blocks the notification, and it
  resumes a suspended audio context. A global 750 ms minimum gap coalesces
  sounds from events that arrive close together into one sound; each
  notification still delivers. When notifications cannot be shown, the
  authenticated shell shows a persistent notice from `NotificationBlockedNotice`.
  `useNotificationBlockedReason` is the only owner of
  `Notification.requestPermission()`: it requests permission on mount and again
  on the first user gesture.

For an ephemeral child target, the notification title is the child displayed
name: `<parent display name> · <branch part>`. The parent part is the parent
row display name: its name, else its team name, else `Chatroom`. The branch
part is the workspace `rememberedBranch`, else the named live head branch. The
delimiter is one space, U+00B7, one space. An effectively sensitive child shows
`MASKED_BRANCH` in place of the branch part while privacy mode is on, and its
real branch part while privacy mode is off. The parent display name stays
visible. A missing parent row, a detached head with no remembered branch, or
an unknown branch keeps the child name as the title, else `Ephemeral chatroom`.
The body stays `Tasks complete`, and neither the title nor the body contains a
chatroom id. The main chatroom notification title and body stay unchanged.

## Where children appear

At every width the `/app` listing nests each parent's active children under its
card, and under its row in the table view. The group uses a compact listing
density that matches the card and table typography and shares the parent
surface. It indents under the parent with the same left border guide as the
sidebar group. It keeps the same phases, actions, recovery and menus. The card
grid uses 1 column below 768px, 2 columns from 768px to 1279px, 3 columns from
1280px to 1535px, and 4 columns from 1536px, so a desktop card is never narrower
than 360px. In the table view at 1024px and wider the group is inset 37px so the
child name aligns with the parent name column; below 1024px it stays inset 16px.
The desktop sidebar and the `/app` listing carry the same rows and recovery
block.

Each active child row shows the one child displayed name above its branch line.
The displayed name is `<parent display name> · <branch part>` when the parent
row exists and a branch part exists. The parent part is the parent row display
name: its name, else its team name, else `Chatroom`. The branch part is the
child workspace remembered non-resting branch (`rememberedBranch`), else the
live head branch when it is a named branch. The raw value `'HEAD'` means a
detached head and gives no branch part. The delimiter is one space, U+00B7, one
space (`EPHEMERAL_CHILD_NAME_SEPARATOR`). One pure rule,
`resolveEphemeralChildDisplayName`, builds the name. When the parent row is
missing, or the workspace has no branch part, the row shows the child's own
name, else `EPHEMERAL_CHILD_FALLBACK_NAME` (`Ephemeral chatroom`). The name
never shows only a parent part or only a branch part. The displayed name is one
`truncate` text node on every row, so a long name keeps its end ellipsis.

The same displayed name appears in the sidebar nested child row, the mobile
ephemeral sheet child row, the `/app` listing card and table child rows, the
Cmd K child row, the child handoff notification title, the open ephemeral
chatroom header, and the browser tab title. The open chatroom header and the
browser tab title never mask.

The child branch line shows only the live branch of the child's own primary
workspace when it is known. A detached head shows `detached HEAD`, never the
literal `HEAD`. The line never adds a previous clause. The line stays when
the branch part repeats the live branch, and the row keeps its 46 px height
with a branch line and 32 px without one. An effectively sensitive child shows
`MASKED_BRANCH` alone in place of the branch line while privacy mode is on,
including a detached head; the mask shows no part of the branch name. The
composed name masks only its branch part: `<parent display name> · MASKED_BRANCH`;
the parent display name stays visible. The own-name fallback never masks. A
non-sensitive child shows its real branch line with privacy mode on and off.
With privacy mode off, every surface shows the real name and branch of a
sensitive child too.

The child row menu shows `Rename Chat` and the open chatroom title menu shows
`Edit Name` only while the row or header shows the child's own name. The
stored name and the rename mutation do not change.

The open chatroom bottom bar never masks its branch. It shows the live branch
only for an ephemeral child: `<live branch>`, `detached HEAD`, or empty. It
never adds a previous clause on its desktop branch trigger and its title, the
mobile compact bar, or the mobile workspace-details branch row, with privacy
mode on and off. A main chatroom keeps its previous clause. The desktop label
caps at 200 px with one-line end truncation. It keeps the `formatBranchLabel`
handling: a detached head shows `detached HEAD`, and an unknown branch stays
empty. A main chatroom is sensitive on its own `sensitive` mark. An ephemeral
child is sensitive on `effectiveSensitive`, the child's own mark or its parent
main chatroom's mark. Privacy mode is stored in browser `localStorage` under
the `chatroom:privacy-mode` key, so the preference survives reloads and
chatroom switches. It starts on when nothing is stored, and an invalid stored
value falls back to on. A storage failure does not break the view. One
`PrivacyModeProvider` in the `/app` layout owns the preference for the `/app`
listing, Cmd K, the sidebar, the sheet, and the handoff notification listener.
A missing provider reads privacy mode as off, so the branch labels and the
composed branch part fail open. The top-right privacy-mode toggle changes
every masked surface in place without a reload. The mask replaces only the
branch text: the branch line and the `GitBranch` icon stay. A row with an
unknown branch, and a `preparing`, `starting`, or completed row, shows no
branch line and no placeholder. The label is passive text: it adds no action,
no focus stop, and no change to the row accessible name shape. The row
accessible name stays `<displayed name>` or `<displayed name>, <phase word>`.

The Cmd K `Chatrooms` dialog shows one child row under its parent at every width.
A `preparing`, `starting`, `failed`, or `ready` child has a row. `deleting`,
`delete-failed`, and completed children never have a row. A completed child never
matches the dialog search, including a search that matches only that child. A
child row opens the same `/app/chatroom?id=` route as its parent.

The Cmd K dialog matches a child on its chatroom id, its displayed name, and the
branch label its row shows. Because the displayed name contains the parent name
and the remembered branch, a query matches the child by the parent name and by
the remembered branch. A masked child matches only the masked displayed name and
`MASKED_BRANCH`, never its real branch. The child's own name is not a separate
term while the row shows the composed name; in the own-name fallback, a query
matches the child's own name. With privacy mode off, a sensitive child matches
the real displayed name. A detached head matches as `detached HEAD`. A row with
no branch line adds no separate branch search term: a missing or blank branch,
and a `preparing`, `starting`, or completed row. A `preparing` or `starting` row
whose displayed name includes the branch part still matches that part through
the name. A branch match keeps the parent row as the anchor above the matching
child row.

A child row with a branch shows the branch under its name in the sidebar's nested
branch style with a `GitBranch` icon. That row is 46 px tall; a child row without
a branch stays 32 px. A long branch truncates on one line. The branch is passive
text and keeps the row's accessible name shape unchanged.

The list shows only active children, in query order. A completed child never
renders as a listing row, regardless of cleanup state. A parent with only
completed children renders no group in the sidebar or `/app` listing, the
existing empty panel in the mobile sheet, and its parent row only in the Cmd K
dialog.

The chatroom listing sidebar and the `/app` listing use one rule for the
`Active` section. A main chatroom belongs in `Active` when its own status state
is `active` or `attention`. It also belongs in `Active` when at least one
non-completed ephemeral child has status state `active` or `attention`. A
completed child never places its parent in `Active`. The child group stays
nested under its parent. An offline parent with an online child moves into
`Active` with its group.

The Cmd K dialog uses the same rule to order its rows. In browse mode it shows
the current chatroom first, then online chatrooms, then offline chatrooms. In
search mode it shows matching online chatrooms before matching offline
chatrooms. Fuzzy score order stays inside each group.

A pending or failed owned-child read draws no group and no error text. The read
retries on the next navigation.

## Main chatroom branch label

Each listed main chatroom row shows the live branch of its own primary
workspace under its display name on `/app` (card grid and table view), in the
left sidebar (Active, recency sections, and the expanded Completed section),
and in the Cmd K `Chatrooms` dialog. A main room with more than one workspace
shows its primary workspace branch only.

The display rule is `getMainChatroomBranch` in
`apps/webapp/src/modules/chatroom/components/ephemeral/ephemeralRowState.ts`.
It calls `formatBranchLabel`, and the copy helper `formatPreviousBranchLabel`
in `ephemeralCopy.ts` builds the one previous clause. The label is
`<current> (previously: <remembered>)` when the current branch is resting, a
remembered non-resting branch exists, and the two names differ. The resting set
is the resolved `defaultBranch` alone; when `defaultBranch` is absent, `main`
and `master` are resting and no other name is. A non-resting current branch
shows its branch alone. A detached head shows `detached HEAD` and never the
literal `HEAD`, with no previous clause. An unknown branch shows no branch line
and no placeholder. The shared passive component `ChatroomBranchLine` renders
the label. A main chatroom is sensitive on its own `sensitive` mark. A
sensitive room shows `MASKED_BRANCH` alone in place of the whole label and keeps
the `GitBranch` icon and the line only while privacy mode is on, as a sensitive
child does. Privacy mode off shows the real label. A sensitive room with an
unknown branch shows no branch line. The `/app` listing, the sidebar, and the
Cmd K dialog read the one `PrivacyModeProvider` in the `/app` layout; a missing
provider reads privacy mode off, so the labels fail open.

The branch label is passive text: it is `aria-hidden`, has no click target and
no focus stop, and does not change the row accessible name. A long branch
truncates on one line. A row without a branch keeps its one-line height: the
`/app` card, the table row, and the sidebar row keep their current heights. In
the Cmd K dialog a main item row is 46 px with a branch and 32 px without one;
`getChatroomSwitcherItemRowHeight` serves the item style and the virtualizer
estimate.

`/app` search (`filterChatrooms`) and Cmd K search (`getChatroomSwitcherKeywords`)
match the branch label the row shows, including the previous clause and
`detached HEAD`. The search and the row read one privacy state: a sensitive room
with privacy mode on matches only `MASKED_BRANCH` and never its real branch or
remembered branch; with privacy mode off it matches its real branch. A
display-name match still returns the room. A branch change updates the line in
place on the next listing read. Gaining or losing a branch adds or removes the
line without a reload.

## Child row status and controls

The sidebar, mobile sheet, and `/app` listing use one child list and one row model.
Active children keep query order. Completed children never render as listing rows.

A ready child uses the normal chatroom activity dot:

| Activity      | Dot   |
| ------------- | ----- |
| Working       | Blue  |
| Waiting       | Green |
| Transitioning | Amber |
| Stuck         | Red   |
| Idle          | Muted |

An unresolved or failed status read shows the muted loading dot without agent controls.
A ready child shows no Ready word.
Preparing, Starting, and Deleting use an amber pulsing dot.
Failed and Delete failed use a red dot.
Completed takes priority over every phase and uses a muted dot without a pulse.
Listing surfaces hide completed children.

A ready child has the normal Stop, Start, and Restart controls.
Stop appears when the room can stop. Start appears when its agents are stopped or absent.
Restart appears when its agents run. Start keeps the normal favourites check.
Action failures appear below the acting row. No other phase has agent controls.
Failed keeps Retry setup. Delete failed keeps Retry delete for an earlier delete request.
No child row has a trash control.
Starting and ready rows show one muted host credential warning when the host reports one.
A failure or delete failure keeps its own reason and hides the credential warning.

A click on a child row opens `/app/chatroom?id=<childId>` for the phases
`preparing`, `starting`, `failed`, `ready`, and completed.
Enter and Space open an openable child (`preparing`, `starting`, `failed`, `ready`, completed).
A navigable non-ready row keeps its phase word in the accessible name (`<displayed name>, <word>`).
A navigable row has no `aria-haspopup`.
The nested sidebar row menu opens from right-click, Shift+F10, or the context-menu key.
The listing and sheet rows use the `Chatroom actions` control.
The mobile sheet has a visible Chatroom actions control with 44-pixel targets.
The `/app` listing rows at every width use 28px triggers with a 44px minimum row height.
`deleting` and `delete-failed` children are non-openable. They have no role, no tab stop,
and no menu.

Preparing, Starting, Ready, and Failed offer Mark as Read or Mark as Unread, plus Mark as Complete.
Deleting and Delete failed have no menu.
A completed child has no listing row, menu, or agent controls.
A failed completion cleanup offers only Retry workspace cleanup in the parent recovery block.

Completion asks for confirmation before it stops agents and command runs.
The dialog states that in-flight work and the copied workspace are removed.
The user approved removing the copied workspace, including uncommitted files.
Cancel leaves the room active.
A failed completion leaves the dialog open with an inline error and permits another attempt.

A completed child leaves the list when `chatrooms.complete` succeeds, regardless
of cleanup state. It keeps its messages and history, and stays readable at its
direct `/app/chatroom?id=` link. It does not enter the main chatroom Completed
section or the `/app` Complete tab. After a confirmed completion removes the row,
focus moves to the parent row, the parent card or table row, or the sheet Close
button.

A pending or finished completed cleanup shows no row and no recovery item. A
parent with only completed pending or finished children shows the existing empty
drawings. A failed completed cleanup shows one parent-level `WORKSPACE CLEANUP FAILED`
recovery block on the sidebar, mobile sheet, and `/app` card and table groups at
every width. Each item names the completed chatroom, shows the mapped
host failure, and offers Retry workspace cleanup. A failed retry shows the inline
error under that item only. An accepted retry returns cleanup to pending and
removes the item.

## Setup progress header on the ephemeral child page

The chatroom-scoped read `ephemeralStarts.getForChatroom({ chatroomId })` returns
`null` for an unauthenticated caller, another owner, a main chatroom, and a
room with no setup row. For an owned ephemeral child it returns `phase`,
`completed`, the deprecated `archived` alias with the same value, `steps`, and the optional `errorCategory`, `errorMessage`,
`failedStep`, and `credentialWarning`. `steps` defaults to the initial three
pending steps. Retired stored error categories and failed steps map to
`undefined`. The read updates as the host reports a step or the phase changes.

The header shows in the main content column in normal flow for a non-completed
ephemeral child in `preparing`, `starting`, or `failed`. It renders nothing
while `ephemeralStarts.getForChatroom` is pending, and it is hidden for
`ready`, completed, `deleting`, and `delete-failed`.

The header stacks vertically at every width. The heading block sits above the
body. The three steps form a vertical checklist. In the failed state, the failed
step line sits above `Retry setup`.

- It shows the waiting heading and subline for `preparing`, `starting`, and
  `failed`, the three steps in host order, the failure block, the failed step
  line, the credential warning while active with no failure, and `Retry setup`
  when failed.
- It never shows `WAITING_COPY.note` or raw host text, raw error codes, raw step
  ids, or raw credential warning codes.
- While `ephemeralStarts.getForChatroom` is pending, it renders nothing: no
  band, no skeleton, and no spinner. A child that is already set up never
  shows a setup placeholder, and the header appears only for a settled
  `preparing`, `starting`, or `failed` read.
- A read error shows the fallback error and `Try again`. The header has no
  close, dismiss, or collapse control, no dialog role, no backdrop, and no focus
  trap.
- `Retry setup` disables and shows a busy state while in flight. A rejected retry
  shows `Could not retry the setup. Try again.` inline. A successful retry returns
  the child to `preparing` and keeps the header visible.
- `SetupChecklistModal` and the `Open setup` header button never render for an
  ephemeral child in any phase. Main chatrooms are unchanged.
- The composer and available chatroom functions stay enabled. The header adds no
  `disabled` or `inert` to a sibling region. Workspace-dependent controls keep
  their existing unavailable state until a workspace exists.
- The header caps at 50% of the main content column with internal vertical
  scroll.

## Setup-period messages

A user message sent while the child is `preparing`, `starting`, or `failed`
stores through the normal send path. With no active task the message appears in
the timeline at once. With a pending or in-progress task the message stages in
`chatroom_messageQueue`, shows the queued indicator, and promotes after ready.
The one-active-task rule stays intact.

`sendAutomatedUserMessage` sets `messageWakeRequestedAt` on the setup row once,
in the same transaction as the message store, when the phase is `preparing`,
`starting`, or `failed`. A `ready`, `deleting`, or `delete-failed` child sets no
marker. `retryEphemeralChatroom` keeps the marker, so a message sent while
`failed` survives the retry and wakes on the next ready transition.

On the ready transition, `internal.ephemeralRuns.dispatch` settles the pending
first message, then the pending run, then the message wake. The message-wake
dispatch starts the child's agents from the child's effective launch
configuration, clears the marker, and schedules
`internal.agents.startNonRunningAgentsForChatroom`. A repeated dispatch, a
repeated ready report, and a retry observe the cleared marker and start no extra
agents.

The sweep selects pending wakes through `by_messageWakeRequestedAt` with the
same grace window and batch bound as the first message and run. It rescues a
ready child whose scheduled dispatch never ran. It clears the marker on an
completed, deleting, or expired child without deleting the stored message. A wake
abandoned past the seven-day window settles while the message and task stay in
the timeline.

## Eligibility

`chatrooms.getEphemeralEligibility` answers one question: can the addressed
chatroom start a child now? An owned main chatroom id is its own target. An
owned ephemeral chatroom id resolves to its stored main parent. The resolved
main parent must hold all four conditions:

1. the parent exists, is owned by the caller, and is `main`;
2. its primary workspace is active;
3. a fresh workspace host of the caller advertises that workspace's machine;
4. the workspace host can be named as the request target.

Each refusal names one reason: `not-main`, `workspace-missing`, `host-offline`
or `host-unbound`. A missing, foreign, or orphan chatroom returns `not-main`.
The eligible result, and the `workspace-missing`, `host-offline`, and
`host-unbound` results, name the resolved main parent in `parentChatroomId`.
Setup does not read a Docker capability.

The workspace host stores `servedMachineId` on its presence row.

## Create and retry

`chatrooms.createEphemeralChatroom({ parentChatroomId, idempotencyKey,
teamPresetId?, agentModelPresetId? })` writes the child, its setup row and a
targeted start request in one transaction. It returns `{ chatroomId,
startRequestId }` at once; readiness takes minutes and is watched through the
request. An owned main chatroom writes the child under itself. An owned
ephemeral chatroom id writes the new child under its main parent, so the child
is a sibling. The child inherits the main parent team, standing instructions,
and primary workspace. The optional `teamPresetId` and `agentModelPresetId`
choices override the inherited team and preset selection; an absent choice
inherits from the parent.

The same `(user, idempotencyKey)` returns the stored ids and writes nothing. It
ignores `teamPresetId` and `agentModelPresetId`, including an invalid choice. A
different key creates a second child with its own choices. A missing, foreign,
or orphan chatroom is rejected before any write. A rejected team or preset
choice fails with `VALIDATION_ERROR`, names `teamPresetId` or
`agentModelPresetId` in `fields`, and writes no row. No
`chatroom_rooms.parentChatroomId` stores an ephemeral chatroom id.

`chatrooms.retryEphemeralChatroom({ chatroomId })` starts one new request for
the same child. It takes no team or preset argument and keeps the stored team
and selection. A child that is not `failed` returns its current request id and
creates nothing. A retry removes the child's old workspace and primary rows and
clears the copy facts (`copyCompletedAt`, `copyHostId`) and the credential
warning, so the phase returns to `preparing` and no stale warning describes the
new attempt. It preserves every prior host that may still hold a copied folder
in `staleCopyHostIds`. A new copy on the same host removes that host from the
list. A requestless setup that already has a copy refuses a retry with
`CONFLICT`.

### New Ephemeral Chatroom dialog

The shared dialog shows two create-time choices below the message input:
`Team` and `Model preset`. Both default to `Inherit from parent`. The team
choice sends `teamPresetId` when it is a preset, and omits it on inherit. The
preset choice sends `agentModelPresetId` for a named preset, sends `'none'` for
`No preset`, and omits it on inherit.

The team panel lists `Inherit from parent`, then `Duo`, `Solo`, and `Trio v2`.
It offers no preset create, edit, or delete action. Each row shows the team
roles below the name.

The preset panel lists `Inherit from parent` only when `inheritAvailable` is
true or the listing is unavailable. It then lists `No preset` and the owner's
presets for the effective team kind and the parent source machine. A named
preset list includes the `Search presets...` field. The inherit row shows
`Parent: <name>` when the parent preset resolves, else `Parent has no preset`.

A team change clears the explicit preset pick. When the new team kind matches
the parent team kind, the preset choice resets to `Inherit from parent`. When
it differs, the preset choice resets to `No preset`.

While the eligibility read loads, the choices show a two-field skeleton with
the loaded geometry and no triggers. While the preset options read is pending
for a chosen team, the preset trigger reads `Loading presets...`, the preset
trigger is disabled, and `Create Chatroom` is disabled. With the team choice on
`Inherit from parent`, `Create Chatroom` stays enabled and sends no choice
arguments.

When the owner has no saved preset for the effective team kind and machine, the
preset panel shows the note `No saved presets for this team.`. When the listing
is unavailable, the preset panel shows the note `Presets are unavailable for
this chatroom.` and no search field. The team choice and `Create Chatroom`
stay available in both states.

A rejected create keeps the dialog open and keeps every input. The existing
inline feedback line shows the failure. `VALIDATION_ERROR` with
`fields: ['agentModelPresetId']` shows the preset message. `VALIDATION_ERROR`
with `fields: ['teamPresetId']` shows the team message. Any other failure shows
`CREATE_FAILED_COPY`. The line clears on the next message edit, team change,
preset pick, or Dismiss.

The desktop dialog height is `sm:h-[26rem]`. At 640 px and wider, the two
choices sit in one row of two equal columns. At 360 px, they stack in one
column. The tab order is message textarea, `Add Attachment`, Team trigger,
Model preset trigger, `Create Chatroom`, `Cancel`, and header `Close`. Escape
with a picker panel open closes the panel and keeps the dialog open.

## Team inheritance

A new child starts with its parent's active team. The create call writes the
child's team assignment in the same transaction as the chatroom row, so a failed
create writes no team. For a custom or imported parent, the child copies the
parent's deprecated `teamRoles` and `teamEntryPoint` fields. A preset parent
resolves its own roles, so a preset child keeps those fields absent.

An absent `teamPresetId` inherits the parent's active team. A chosen
`teamPresetId` accepts only the selectable builtin presets `duo`, `solo`, and
`trio-v2`. A retired `trio` or a custom structure reaches a child through
inherit only. A chosen preset writes its structure id (`duo@1`, `solo@1`,
`trio-v2@1`) and leaves the deprecated `teamRoles` and `teamEntryPoint` fields
absent. Any other `teamPresetId` is rejected with `VALIDATION_ERROR` and
`fields: ['teamPresetId']` before any write.

A parent with no active team yields the default preset, `trio-v2`. A parent row
that is absent yields the same default. One additive migration,
`migrations:backfillEphemeralChatroomTeams`, gives an existing child the same
team. An assigned child is skipped, so a rerun changes nothing.

The copy is a one-time snapshot. A later team switch in the parent does not
change the child. The user can switch the child's team directly.

The team picker marks only the team assigned to the room. An unassigned room
shows `Select team` and marks no option, so one click selects a team.

## Preset selection inheritance

`createEphemeralChatroom` accepts an optional `agentModelPresetId`. It has
three outcomes:

- absent inherits: the child copies the parent's selection row unchanged, or
  writes no row when the parent has none;
- `'none'` writes no selection row;
- a named preset id writes one selection row for the child with the caller as
  `userId` and the create time as `updatedAt`.

The create call also records `agentModelPresetChoice` on the setup row:
`'inherit'` when `agentModelPresetId` is absent and `'chosen'` when it is a
preset id or `'none'`. A retry keeps the stored value. Older rows have no value
and read as `'inherit'`.

At child start, each role in the child's active team takes its harness and
model from the first source that has an entry for the role:

1. the child's saved launch row for the role in the child workspace;
2. when `agentModelPresetChoice` is `'chosen'`, the entry for the role in the
   preset named by the child's selection row;
3. when the child inherited, the parent's newest saved launch row for the role.

`'none'` writes no selection row, so a `'none'` child starts no role until the
user applies a preset or saves a child launch configuration. A source that is
missing or unusable skips the role and never blocks the message. A child team
switch deletes the selection row, so the child starts no role until the user
applies a new preset. Parent launch rows match only the child's active
`teamStructureId`, so a changed `teamPresetId` inherits no parent rows. A retry
registers a new child workspace, so child launch rows for the old workspace no
longer apply.

A named preset must belong to the caller, match the child's effective team
kind, and match the parent's source machine. Effective team kind means the
chosen team kind, else the parent's active team kind, else `trio-v2`. Source
machine means the parent's primary workspace machine. A preset that is missing,
another owner's, a different team kind, or a different machine is rejected with
`VALIDATION_ERROR` and `fields: ['agentModelPresetId']` before any write.

An absent `agentModelPresetId` with a chosen team of another kind still copies
the parent selection row unchanged. The dialog sends `'none'` in that case.

`agentModelPresets.listEphemeralCreatePresetOptions({ parentChatroomId,
teamPresetId? })` returns the preset options for the dialog. The available
result has `teamKind`, `parentTeamKind`, `inheritAvailable`, `inheritedPreset`,
and `presets`. Presets are the caller's presets for the parent source machine
and the effective team kind. `inheritAvailable` is true only when `teamKind`
equals `parentTeamKind`. `inheritedPreset` is the parent selection summary when
it resolves in that scope, else null. An owned ephemeral child address resolves
its main parent. A missing, foreign, or orphan room returns
`{ available: false, reason: 'not-main' }`. A parent with no active primary
workspace returns `{ available: false, reason: 'workspace-missing' }`. A
non-selectable `teamPresetId` is rejected with `VALIDATION_ERROR` and
`fields: ['teamPresetId']`.

The selection is a create-time snapshot. A later parent change never reaches
the child. A child team switch deletes the child selection row and leaves the
parent row unchanged. A repeat create with the same `(user, idempotencyKey)`
ignores `teamPresetId` and `agentModelPresetId`, and a new key creates a second
child with its own choices. Existing children are not backfilled, and no
migration runs.

## Standing instruction inheritance

A new child copies its parent's active standing instructions in the same create
transaction. Active means `standingInstructionsEnabled` is `true` and the
trimmed content is not empty. The child stores the trimmed content, sets
`standingInstructionsEnabled` to `true`, and copies the parent's title when the
trimmed title is not empty. A disabled, blank, or absent parent instruction
copies nothing.

A direct parent edit does not change the child. The create-time copy is a
snapshot, like team inheritance. A retry keeps the child's current values.
Existing children are not backfilled: the parent's create-time state cannot be
reconstructed, and a child may already have its own instruction.

One exception breaks the absolute snapshot rule. An explicit apply-to-all
template update patches every owned chatroom that uses the template, including
an inherited child, because propagation matches the old template content by
trimmed content key. The user opts in with "Apply to all my chatrooms using
this template". A child whose instruction no longer matches the old template
content is skipped. This behaviour is deliberate and is not an error.

## The workspace copy

The workspace host copies the parent's primary workspace directory. The source
is the parent directory; the destination is
`~/.chatroom/fleets/<urlHash>/workspaces/<project>-<chatroomId>`. `<project>` is
the sanitized folder name of the parent workspace directory
(`basename(sourceWorkingDir)`): each run outside `[A-Za-z0-9_-]` becomes `-`,
leading and trailing `-` are trimmed, and the result is at most 40 characters.
When no project segment survives sanitization, the destination is
`workspaces/<chatroomId>`. The path stays under the existing root so old copies
remain deletable.

When `git` is available and the source is a work tree, the copy resolves the
repository root and lists tracked, modified and untracked files with
`git ls-files --cached --others --exclude-standard`. A nested workspace keeps
its repository-relative path inside the copied repository. The copy includes
the repository metadata and history. It materializes objects borrowed through
`objects/info/alternates` before it removes that host path. When git is
unavailable or the source is not a work tree, a recursive copy skips `.git` and
`node_modules`.

The destination is always replaced, never appended. A missing source fails with
`workspace-missing`; a failed copy fails with `workspace-copy-failed`. Neither
category names a failed step. A failed copy removes any partial folder.

The copy work and the child use one folder per chatroom. Nothing mounts or
copies the parent directory into the child folder, so work in the child cannot
change the parent's files.

When the host has a GitHub token, the copy names the host `gh` as its HTTPS
credential helper. A failed helper write and missing `git` or `gh` sign-in
become one credential warning code on the setup row.

The host reports the finished copy with
`chatrooms.writeEphemeralWorkspaceCopied`. The report carries the absolute host
path of the selected directory inside the copy. The copy root is the destination
above; for a nested Git workspace, the reported path is
`<copy-root>/<selected-relative-path>`. The backend records
`copyCompletedAt` and `copyHostId` (from the claimed request host), registers
that path as the child's primary workspace on the source machine, and returns
`{ ok: true, registered }`. A retried report keeps one workspace and one
selection. The phase moves from `preparing` to `starting` only after that write.

When registration fails, the mutation returns `registered: false`. The host
removes the copied folder and completes the request failed with
`workspace-register-failed`. A lost source machine returns `source-missing`; an
unusable path returns `invalid-path`.

## Host-only setup

The copied directory on the host is the only runtime resource setup creates.
No Docker command, image pull, container, probe channel, machine credential or
reduced container daemon runs. The source machine daemon already starts the
child's agents in the copied selected directory through the registered primary
workspace. For nested Git workspaces, that directory is
`<copy-root>/<selected-relative-path>`; cleanup removes `<copy-root>`.

No production path writes an ephemeral machine credential file to disk. The
host GitHub token stays in memory, and the copied repository uses the host `gh`
credential helper. On startup, the main daemon and the workspace host daemon
remove legacy credential files from retired fleet roots:
`~/.chatroom/fleets/*/credentials`, `~/.chatroom/fleet/credentials` and
`~/.chatroom/fleet-retired-*/credentials`. Cleanup removes only `.token`,
`.auth-token` and `.github-token` files and empty `credentials/` directories.
It keeps `state.json`, `workspaces/`, `outbox/`, logs, unrelated files and other
`~/.chatroom` data. A missing root is a no-op, and a cleanup error warns
without blocking startup.

Credential warning codes are fixed: `git-missing`, `gh-missing`,
`gh-unauthenticated` and `gh-check-failed`. The host never sends user-facing
text.

## The start request

The request gains an optional `targetHostId`. The workspace host is the target,
so a host without the source cannot claim the request. A request with no target
keeps the any-host claim. The claim reads a bounded batch and picks the first
request that is untargeted or targeted to it.

The claim returned to the host also carries the setup facts: the chatroom id and
the source machine and directory. That is how the host copies the right
workspace without a workload field on the request row.

The start request has three steps in order:

1. `claim-host` — the host claim completes this step;
2. `copy-workspace` — the host copies the parent workspace and writes the
   GitHub helper or credential warning;
3. `register-workspace` — the host reports the copy and registers the primary
   workspace.

Steps move forward only. `ready` requires all three steps succeeded,
`copyCompletedAt` set and a registered primary workspace. `ready` carries no
`machineId`.

The six error categories are `no-host`, `host-lost`, `setup-timeout`,
`workspace-missing`, `workspace-copy-failed` and `workspace-register-failed`.
The three time categories are written only by the backend sweep. The three
workspace categories carry no failed step. Each category has fixed user copy.

The workspace host daemon polls the backend over its stored CLI session, keeps
its presence row and lease, serves a delete before a start, and finishes the
in-flight work before shutdown. The main daemon supervises one workspace host
daemon for its backend URL. `chatroom ephemeral daemon start|stop|status`
manages the same daemon manually. `chatroom ephemeral machine *` does not exist.

## Backlog inheritance

An ephemeral chatroom has no backlog rows.

`requireBacklogChatroom` resolves the addressed chatroom to its parent before
any read or write. Every backlog handler uses it, so the single-row rule holds
by construction: no `chatroom_backlog` row stores an ephemeral chatroom id.
The caller may address the child, and access is checked on both the child and
the parent.

## Saved command inheritance

An ephemeral chatroom owns no saved commands.

`requireSavedCommandChatroom` resolves the addressed chatroom to its main parent
before a saved-command write. `requireAvailableSavedCommandChatroom` does the
same for a read. List, create, edit and delete work on the main chatroom's
chatroom-scoped commands, and the `user` scope is unchanged. Duplicate names are
checked against the main chatroom. The caller may address the child, and access
is checked on both the child and the parent.

A read on a child with a missing parent returns the caller's user-scoped
commands only. A write that resolves to a missing parent fails with
`INVALID_STATE`.

Deleting or completing a child keeps the main chatroom's commands.
`migrations:moveEphemeralSavedCommandsToMainParent` moves every existing
chatroom-scoped row stored against an ephemeral chatroom to its main parent. It
leaves a row untouched when the parent is missing or the name collides on the
parent. A second run changes nothing.

## Run a backlog item

"Run in Chatroom" lists only the item's runnable ephemeral children. It never
lists the main chatroom or any non-ephemeral chatroom. A child row appears in
`preparing`, `starting` or `ready`. The picker hides `failed`, `deleting`,
`delete-failed` and completed children, and states that rule in one muted line.

The primary action is `Run in a new ephemeral chatroom`. It starts a new child
without a child selection, requires a connected workspace host, and opens the
waiting phase. Existing children have no preselection. A selected child exposes
`Run in the selected chatroom`, which calls
`runBacklogItemInEphemeralChatroom` with the child id and item id. The backend
owns the run.

`chatrooms.createEphemeralChatroom` accepts an optional `runBacklogItemId`. The
create transaction validates the item against the parent and stores
`runBacklogItemId` with the pending marker `runRequestedAt`. The create is
idempotent, so a repeated key never arms a second run.

Closing the dialog during setup is immediate, and the child still runs the item
when setup becomes ready. A closed dialog does not navigate to the child.

When the start request becomes ready, `internal.ephemeralRuns.dispatch` runs
once. It starts the child's agents from the child's effective launch
configuration (see Preset selection inheritance). The child supplies its
copied workspace and working directory. Each start uses `wantResume: false`,
so a fresh copy never resumes a parent session. Each started role gets a child
launch snapshot for later message wakes. A role with no usable configuration
is skipped and does not block the run.

The dispatch then writes exactly one user message:

```text
Raise a PR for the attached backlog item
```

The message carries the backlog item as an attachment. The same transaction
clears `runRequestedAt`, stores `runDispatchedAt` and `runMessageId`, and
schedules the message wake. A repeated dispatch, a repeated ready report, a
retry and a sweep rescue all observe the cleared marker and send nothing.

`chatrooms.runBacklogItemInEphemeralChatroom` queues the run for an existing
child. A ready child returns `sent`. A preparing or starting child returns
`queued` and sends on its ready transition. A repeat on the same item returns
`already-sent`.

The sweep rescues a ready pending run whose scheduled dispatch never ran. A run
on a non-active or deleting child settles with `chatroom-not-active`. A run
whose item is missing, closed or deleted settles with `item-unavailable`. A run
abandoned past its seven-day window settles with `expired`. Every skip clears
the marker.

A parent with no started role yields the message and no agent. The run remains
visible in the child timeline.

## First message

`chatrooms.createEphemeralChatroom` accepts an optional `firstMessage`. The
create transaction rejects an empty trimmed value and stores
`firstMessageContent` with the pending marker `firstMessageRequestedAt`. The
first-message marker is separate from `runBacklogItemId` and `runRequestedAt`,
so a later Run in Chatroom on the same child still arms and delivers its run.

On the ready transition, `internal.ephemeralRuns.dispatch` settles the pending
first message before the pending run. It writes one user message with the
stored text, starts the child's agents, and schedules the message wake. The
same transaction clears the marker and content and stores
`firstMessageDispatchedAt` and `firstMessageMessageId`. A repeat dispatch, a
repeat ready report, a setup retry and a sweep rescue send nothing more.

The sweep selects pending first messages through `by_firstMessageRequestedAt`.
A first message on a non-active or deleting child settles with
`chatroom-not-active`. One abandoned past the seven-day window settles with
`expired`. Every settle clears the marker and content.

## Delete

Deleting a child is host-pulled. No backend-to-host control path is added.

1. `chatrooms.deleteEphemeralChatroom({ chatroomId })` checks the owner and the
   type.
2. A setup with no copy, no recorded cleanup host and no claimed request host
   deletes at once.
3. Otherwise the mutation queues cleanup for every recorded host: the current
   copy host, the claimed request host and any stale retry host, with duplicates
   removed. It sets `deleteState: requested`, names the first host in
   `deleteHostId`, stores the rest in `remainingCleanupHostIds`, and sets the
   request time and a zero attempt count. The child phase reads `deleting`.
4. The workspace host daemon claims the delete before any start request. A
   claim sets `claimed`, records the claiming host and takes a two-minute lease.
   The named host is the only host that can acknowledge or fail the current
   cleanup step.
5. The host removes every copied workspace folder for the chatroom id, both
   `workspaces/<chatroomId>` and any `workspaces/<project>-<chatroomId>`, then
   acknowledges.
6. `chatrooms.writeEphemeralDeleteAcknowledged` moves cleanup to the next host
   in `remainingCleanupHostIds`, one acknowledgement at a time, until no host
   remains. The final acknowledgement deletes the setup, primary selection,
   workspace rows and chatroom row in one transaction.

A folder that is already gone is a success. A host failure records
`deleteState: failed` with a reason, and the phase reads `delete-failed`. A
repeat delete call returns the current state; on a failed delete it is the
explicit user retry that requeues it. The retry keeps the recorded host and host
queue, so only the same host claims the current cleanup step again. A lost lease
requeues the delete; at three lost claims it fails with `host-lost`. A requested
delete that no host claims within fifteen minutes fails with `host-offline`.
The recorded host's acknowledgement still finishes the cleanup after the row
reads `failed`. Another host cannot acknowledge.

A confirmed delete moves focus after the confirm dialog closes: the sidebar moves
it to the parent row, and the sheet moves it to `Close`. The row hands that
target to the dialog as its final focus, and only a confirmed delete redirects
the dialog's own restore.

## Complete

Completing a child retires its copied workspace and keeps the chatroom as
history. The room is completed at once, so an offline host never blocks the
owner.

The deprecated `chatrooms.archive` and `chatrooms.retryEphemeralArchiveCleanup`
names, the `getLifecycleImpacts` `action: 'archive'` value, and the view field
`archived` remain as deprecated aliases for older webapp bundles. The stored
values `cleanupKind: 'archive'`, `disabledReason: 'archive'`, and
`reason: 'parent_archived'` are data and stay unchanged; a rename needs a
migration.

1. `chatrooms.complete({ chatroomId })` keeps the main-chatroom behavior and
   branches for an ephemeral child.
2. The completion use case stops the child's agents and command runs while the
   workspace rows still exist.
3. It cancels a live start request. A late step, completion or copy report then
   changes nothing.
4. It sets `chatroom_rooms.status` to `completed` in the same transaction.
5. A child with no host work finishes locally: the setup facts are removed.
6. Otherwise the setup row records `cleanupKind: 'archive'` (stored data;
   keep the literal) and
   `deleteState: 'requested'` for every recorded host (current copy host,
   claimed request host and stale retry hosts). The existing workspace host
   claim and sweep then run the host cleanup one host at a time through
   `remainingCleanupHostIds`.

The host removes every copied workspace folder for the chatroom id, both
`workspaces/<chatroomId>` and any `workspaces/<project>-<chatroomId>`. Each
acknowledgement moves cleanup to the next recorded host through
`remainingCleanupHostIds`. The final
acknowledgement removes the setup, primary selection and workspace rows, and
keeps the chatroom row with its messages and its read state.

Completion takes effect even when the host is offline. While the cleanup waits, the
child view reports `cleanupState: 'pending'`. A cleanup that no host claims
within fifteen minutes fails with `host-offline`; three lost claims fail it with
`host-lost`. A failed cleanup keeps the room completed and reports
`cleanupState: 'failed'` with the reason. The recorded host's acknowledgement
still finishes the cleanup after the row reads `failed`. Another host cannot
acknowledge. The owner then retries it with
`chatrooms.retryEphemeralCompletionCleanup({ chatroomId })`, which requeues the
same cleanup kind, recorded host and remaining host queue. The retry requires a
completed child. An active child is refused with `CONFLICT`, even when its delete
is queued or claimed; the delete path owns that cleanup.

A repeated completion returns success and repeats no destructive work. A delete on
a completed child is refused. Completion never cascades: completing a parent leaves
every child active. Marking a chatroom as current is refused for an ephemeral
child with `CONFLICT`; restoring a parent never revives its children.

An agent marks its current ephemeral chatroom complete with
`chatroom complete --chatroom-id=<id> --role=<role>`. The command calls
`chatrooms.complete({ chatroomId, ephemeralOnly: true })`. With `ephemeralOnly`,
an owned main chatroom is refused with `CHATROOM_NOT_EPHEMERAL` and writes
nothing; a completed main chatroom refuses the same way. A missing setup row or
a cleanup in progress still throws `CONFLICT` with its own message. A new
completion returns `cleanup: 'requested'` or `'finished'`, and a repeat returns
`{ success: true, disabledPromptCount: 0, cleanup: null }` with no new stop or
cleanup. The completion stops the chatroom's agents, so the agent stops after a
successful completion and sends no handoff.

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

The proof starts its own workspace host daemon in a temporary HOME and needs
only the local Convex deployment (pushed by the dev watcher). It needs no Docker
and pulls no image. It uses an anonymous session.

When a main daemon runs, it starts the workspace host daemon with its own
backend URL. Use the manual command only for a standalone workspace host with
no main daemon:

```bash
CHATROOM_CONVEX_URL=http://127.0.0.1:3210 chatroom ephemeral daemon start
```
