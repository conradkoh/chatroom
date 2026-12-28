# Feature: Message domain and pages

**Status:** Implemented
**Last Updated:** 2026-11-26

---

## Overview

Chatroom history has one canonical message shape and two first-class groupings: the
**page** and the **conversation session**. Agents and the webapp timeline read history
by conversation session; the page API serves older published CLI versions. This
document defines both, plus the wire projection and the attachment model. It also records which parts of the legacy shape are retained only so
existing documents still validate.

The canonical code lives in:

- `services/backend/src/domain/entities/message.ts` — message vocabulary and the wire `Message`.
- `services/backend/src/domain/entities/conversation-page.ts` — page predicate, constants and `PageRef`.
- `services/backend/src/domain/entities/conversation-session.ts` — session read types and constants.
- `services/backend/convex/conversation.ts` — the page and session API.
- `packages/cli/src/commands/messages/` — the session-based CLI (see
  [messages-cli-reference.md](./messages-cli-reference.md)).

## 1. Message types

`MESSAGE_TYPES` in `services/backend/src/domain/entities/message.ts` is the only
authored list of `type` literals. Both schema unions (`chatroom_messages.type` and
`chatroom_messageReadModels.type`) derive their Convex validators from it, and a
co-located drift test asserts the validator members match the tuple.

```ts
export const MESSAGE_TYPES = [
  'message',
  'handoff',
  'join',
  'progress',
  'new-context',
  'notice',
  'plan',
  'grounding',
  'document',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];
```

`isTimelineMessageType(type)` is true for every type except the two in
`NON_TIMELINE_MESSAGE_TYPES` (`join`, `progress`). The **timeline** is therefore
all rows except `join` and `progress`.

### Per-type invariants

These are the invariants the write funnels produce. The funnel spec asserts them;
they are not a discriminated union.

| type          | sender                  | timeline | page start                                   | per-type fields                                                                                                                                              | notes                                                                                                                                                                                                    |
| ------------- | ----------------------- | -------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message`     | `user` or an agent role | yes      | **only when `senderRole` is exactly `user`** | `sourcePlatform?`, `scheduledPromptId?`                                                                                                                      | User messages get a task when routed to an agent; queued user messages live in `chatroom_messageQueue` and become a row only on promotion.                                                               |
| `handoff`     | agent role              | yes      | no                                           | `targetRole`, `senderAgent?` (written once, handoff only), `terminalHandoffKey?` (handoff-to-user only), `taskOriginMessageId?`, `completedAt?`, attachments |                                                                                                                                                                                                          |
| `notice`      | agent role              | yes      | no                                           | none                                                                                                                                                         | No task transition.                                                                                                                                                                                      |
| `plan`        | agent role              | yes      | no                                           | `supersedesPlanId?`                                                                                                                                          | Immutable. See [Plan messages](/architecture/plan-messages.md).                                                                                                                                          |
| `grounding`   | agent role              | yes      | no                                           | none                                                                                                                                                         | Immutable. See [Grounding messages](/architecture/grounding-messages.md).                                                                                                                                |
| `document`    | agent role              | yes      | no                                           | `documentId`, `documentGroupId`, `documentVersion`, `documentKind`, `documentLabel` (all set together)                                                       | Announcement for a written document version. `content` is the label + `Cite as: <documentId>@<version>`, never the body. Immutable. See [Typed document artifacts](/architecture/document-artifacts.md). |
| `new-context` | system / role           | yes      | no                                           | `contextCreatedBy`                                                                                                                                           |                                                                                                                                                                                                          |
| `progress`    | agent role              | **no**   | no                                           | `taskId`                                                                                                                                                     | Excluded from the timeline and from pages.                                                                                                                                                               |
| `join`        | n/a                     | **no**   | no                                           | none                                                                                                                                                         | Deprecated; no longer created.                                                                                                                                                                           |

## 2. Flat `Message`

`Message` is a flat interface with a closed `type: MessageType`, not a
discriminated union:

- The database rows are flat and must stay flat, because there is no data
  migration and stored rows keep their shape.
- Per-type invariants are enforced where a row is written: `messages.sendMessage`,
  `messages.handoff`, `notifyUser`, `publish-plan` and `publish-grounding`.
- No reader narrows on a per-type field except three `type ===` checks (the
  serializer's plan/grounding tag, the timeline mapper, and new-context
  rendering). A union would force every fixture and consumer to narrow for no
  behavioural gain.

The per-type fields are optional on the flat type and carry a TSDoc invariant
table, repeated above.

## 3. Attachments

Stored rows keep **reference arrays**:

- `attachedTaskIds`
- `attachedBacklogItemIds`
- `attachedMessageIds`
- `attachedArtifactIds`
- `attachedFileIds`
- inline `attachedSnippets`

The wire carries **resolved, flat arrays** under the names the webapp and CLI
already read:

- `attachedTasks`
- `attachedBacklogItems`
- `attachedMessages`
- `attachedArtifacts`
- `attachedFiles`
- `attachedSnippets`

`DeliveryAttachmentsInput` remains the renderer input. `serialize-message.ts`
normalizes the flat wire arrays into it (accepting the older delivery names
`{ status }` / `{ _id }` as well).

## 4. Wire projection

`toMessage(doc, resolvedAttachments): Message` picks exactly the `Message`
fields. A raw `chatroom_messages` document is never spread onto the wire, so
internal columns (`claimedByRole`, `terminalHandoffKey`, `enhancerOriginalContent`,
the deprecated fields below) never reach a client. This makes the wire type exact
and shrinks every message payload.

## 5. Sender snapshot

`senderAgent?: { harness: string; model?: string }` is written on **handoff rows
only**, once, at handoff time. It is informational: nothing routes, filters,
sorts, or resumes on it, and it is never refreshed after the write. Rows without
a snapshot render no chip. The full rules are in
[Handoff sender agent snapshot](/architecture/handoff-sender-agent.md).

## 6. Task linkage

Task linkage lives on the message row:

- `taskId?` — the task created for this message (user messages).
- `taskOriginMessageId?` — the original user message that started the task chain.
- `acknowledgedAt?` — when an agent started work.
- `completedAt?` — when work completed (via handoff).

`task?: { _id, status, content }` is populated **only** by
`getContextForRole` for the `context-xml` profile. It is not part of the page
wire payload.

## 7. Page

A **page** is one user message plus every timeline message from that message up to
the next user message (exclusive). The page API serves older published CLI versions.
The webapp timeline navigates by conversation session (the "Conversation session"
subsection below), not by page.

### Page invariants

1. A page is identified by its **start message id** (`pageId` = `_id` of a
   `chatroom_messages` row). No page table or page id column exists.
2. A start message satisfies `startsPage(m)`: `m.senderRole === 'user' &&
m.type === 'message'`. The comparison is **exact lowercase `'user'`**, matching
   the equality prefix of index `by_chatroom_senderRole_type_createdAt`, so the
   predicate and the index cannot disagree.
3. A page covers `_creationTime ∈ [startedAt, endExclusive)` in `by_chatroom`
   order. `endExclusive` is the `_creationTime` of the next start message in the
   same chatroom, or `null` for the **latest page, which is open**.
4. Page content = rows in the range where `isTimelineMessageType(type)` is true.
   `join` and `progress` are never page content.
5. Pages partition the conversation after the first user message: contiguous,
   non-overlapping, ordered by `_creationTime`. Rows before the first start
   message belong to no page (documented; unreachable through the page API).
6. Navigation: `prevPageId` is the start message immediately before this page's
   start; `nextPageId` is the one immediately after.
7. Queued user messages are not page starts until promoted (the row is inserted
   at promotion). This is the existing "chat history in task processing order"
   rule.
8. The design relies on `_creationTime` being unique per chatroom (the existing
   assumption in `conversation.ts`).

### New Session marker

A **New Session marker** is a user `message` row that requested a fresh session.
The marker is stored on the message row as `startInNewSession`. It is written
once at insert from the message's normalized task envelope
(`sessionPolicy === 'new'`); a legacy `startInNewSession === true` request maps to
the same policy. A row without the field requested `continue`. That covers
historical rows, every non-user row, and every row that requested no new session.

The task envelope on `chatroom_tasks` stays the policy owner. The message column
is a read projection for the timeline and the history surfaces. A pending-task
toggle (`tasks.updateTaskStartInNewSession`) re-syncs the linked page-start
message, so the two cannot disagree. `sessionPolicyConsumedAt` clears only the
task scalar, never the message marker. The backfill migration
`backfillMessageStartInNewSession` patches historical marker rows once.

The backfill cannot restore every historical marker. When a task written before
the task envelope existed had its legacy `startInNewSession` scalar consumed,
the scalar is gone and no envelope records the request. That message stays
unmarked after the backfill. This affects only legacy tasks that a native
harness delivered before this deploy. No code can recover the cleared value.

The marker is one-shot and per message. It changes no page boundary, page id,
`startedAt` or `endExclusive`. A conversation session starts at the marker and
runs to the instant before the next marker, so one session covers one or more
consecutive pages. Rows before the first marker belong to no session; a chatroom
with messages but no marker has no conversation session. Page identity stays
exactly as the invariants above define it.

`conversation.listPages` reads `PageRef.startsNewSession` from the start message
row when `includeNewSessionMarkers` is true. It reads no task document.
`conversation.listSessions` reads the marker chain through
`by_chatroom_startInNewSession` and re-checks every row with
`isNewSessionMarker`. `chatroom messages sessions` prints the session window and
`chatroom messages download` writes a bounded session export.
`chatroom messages download-complete` writes every timeline message in an explicit session. The marker message file
alone carries the `| new-session` header.

### Conversation session

A **conversation session** is the timeline span from a New Session marker,
inclusive, to the instant before the next marker. It exists so an agent can list
one index and download one readable directory instead of traversing pages.

Session invariants:

1. A session is identified by its **marker message id** (`sessionId` = `_id` of
   the `chatroom_messages` row whose `startInNewSession` is true and which also
   starts a page). No session table, session id column or separate identifier
   exists.
2. A session covers `_creationTime ∈ [startedAt, endExclusive)`. `startedAt` is
   the marker's `_creationTime`; `endExclusive` is the next marker's
   `_creationTime`, or `null` for the **latest session, which is open**.
3. Session content = rows in the range where `isTimelineMessageType(type)` is
   true. `join` and `progress` are never session content.
4. Sessions are ordered by marker `_creationTime`, ascending. A repeat read with
   no new marker returns the same ids in the same order.
5. Rows before the first marker belong to **no session**. A chatroom with at least
   one timeline row and no marker has no session tools. A brand-new chatroom with
   no timeline row prints an empty state.
6. A queued user message is not a marker until it is promoted to a
   `chatroom_messages` row.
7. Backend `messageCount` reports timeline rows capped at `MAX_SESSION_MESSAGES` (5000).
   The list reports a capped count as `<n>+`. Complete-download manifests report actual exported counts.

Pages and sessions are both derived spans over the same rows. Page identity is
unchanged. The webapp timeline paginates by conversation session, and the page API
serves older published CLI versions.

### Webapp timeline pages

The webapp timeline shows one page per conversation session plus one optional
pre-session page:

- A **session page** covers one conversation session. Its range is the session range
  `[marker._creationTime, nextMarker._creationTime)` and its first row is the marker
  message row. Its page id is the marker `_id`. A session page holds exactly one New
  Session marker.
- A **pre-session page** covers every timeline row before the first New Session
  marker, or every timeline row when the chatroom has no marker. Its range ends at
  the first marker `_creationTime`, or at the chatroom end when no marker exists. Its
  page id is the webapp sentinel `'pre-session'`. The pre-session page is not a
  session and holds no marker.
- The pre-session page exists only when at least one timeline row precedes the first
  marker. When the first timeline row is the first marker, the timeline has session
  pages only.
- `pageId` is `null` only when the chatroom has no timeline row.
- A selected session marker that is deleted, foreign or no longer a marker selects
  the latest page through `listSessions` with `fallbackToLatest: true`.

The webapp reads the window with `listSessions`, the selected session rows with
`listSessionMessages`, the pre-session rows with `listPreSessionMessages`, and the
live tail with `subscribePageTail` bounded by the page `endExclusive`.

On page selection, the webapp captures the chatroom's
`getLatestTimelineCreationTime` once and freezes it for the selected open page. It
passes `newestFirst: true` with that value as `newestCreationTime`, so batches walk
from the newest row downward while newer rows stay outside the range.
`subscribePageTail` is the live source for the open latest page while older rows
remain unloaded. A closed page passes `newestFirst: true` and its derived
`endExclusive`, with no snapshot bound.

### Start-message identity and `endExclusive`

Because a page id is the start message's `_id`, a page survives edits to its
content: the id never moves. `endExclusive` is a `_creationTime` bound, not an id,
so it is stable for a closed page and `null` only for the open latest page. A
fresh user message closes the previous latest page by supplying its
`_creationTime` as the new `endExclusive`.

### Open latest page

The latest page is open: its `endExclusive` is `null` because no later start
message exists yet. Readers that download it guard against a new start arriving
mid-read. They stop at the first message where `startsPage(m)` is true and
`m._id !== pageId` (the CLI download does this). The webapp re-resolves the session
window reactively, so the selected page flips to the new latest page.

## 8. Fetch batch vs page

Convex pagination returns a result field named `page` (`PaginationResult.page`).
That field is a **fetch batch**, not a domain page. Documentation and code
comments say "fetch batch" for it, and code constants use `FETCH_BATCH_SIZE`
(50) rather than `PAGE_SIZE`. Never call a fetch batch a page.

## 9. API map

Page API, in `services/backend/convex/conversation.ts`:

- `conversation.listPages({ sessionId, chatroomId, pageId?, before?, after?, includeNewSessionMarkers? })`
  → `PageWindow` (`pages`, `selectedPageId`, `prevPageId`, `nextPageId`). Each
  page ref carries `startsNewSession` only when `includeNewSessionMarkers` is
  `true`; the default omits the field.
- `conversation.listPageMessages({ sessionId, chatroomId, pageId, endExclusive?, paginationOpts })`
  → `{ page: Message[], isDone, continueCursor }` (a fetch batch plus its status).
- `conversation.subscribePageTail({ sessionId, chatroomId, afterCreationTime, endExclusive })`
  → `Message[] | null` (≤100 rows).

`listPages` and `listPageMessages` are deprecated for new agent and CLI use. Older
published CLI versions still call them. The webapp timeline no longer calls them.
New agent and CLI code must use `listSessions` and `listSessionMessages`. Removal
waits for the team to confirm that older CLI versions no longer need them.
`subscribePageTail` has no deprecation notice: no CLI version calls it, and it
bounds the live tail for a webapp session page and the pre-session page by the
page `endExclusive`.

Session API, in the same module:

- `conversation.listSessions({ sessionId, chatroomId, selectedSessionMarkerId?, before?, after?, fallbackToLatest? })`
  → `SessionWindow` (`sessions`, `selectedSessionId`, `prevSessionId`,
  `nextSessionId`, `hasTimelineMessages`, `preSession`). Each session summary
  carries `sessionId`, `startedAt`, `endExclusive` and `contentPreview`. It carries
  no message count, so one query never reads the row range of every visible
  session. `preSession` is `{ endExclusive, nextSessionId }` when at least one
  timeline row precedes the first marker, and `null` otherwise. A `nextSessionId`
  of `null` with an `endExclusive` of `null` means the chatroom has no marker.
  When `fallbackToLatest` is `true`, a missing, foreign or non-marker
  `selectedSessionMarkerId` resolves the latest session instead of throwing. The
  default still throws `SESSION_NOT_FOUND` and `NOT_A_SESSION_START`.
- `conversation.getSessionMessageCount({ sessionId, chatroomId, sessionMarkerId })`
  → `{ messageCount, capped }`. Reads one session's row range. The CLI calls it
  once per visible row, one call at a time.
- `conversation.getLatestTimelineCreationTime({ sessionId, chatroomId })`
  → `number | null`. The `_creationTime` of the chatroom's newest timeline row, or
  `null` when the chatroom has no timeline row. It ignores newer `join` and
  `progress` rows. The webapp captures this value on page selection and passes it
  as `newestCreationTime` to a newest-first read.
- `conversation.listSessionMessages({ sessionId, chatroomId, sessionMarkerId, endExclusive, paginationOpts, includeDocumentBodies?, newestFirst?, newestCreationTime? })`
  → `{ page: Message[], isDone, continueCursor }`. The range starts at the marker
  row, inclusive. The backend derives the end from the next marker. A supplied
  `endExclusive` may narrow the range but never widen it, so `null` cannot open a
  closed session. A missing, deleted or foreign marker rejects with
  `SESSION_NOT_FOUND`; a row that is not a marker rejects with
  `NOT_A_SESSION_START`. Omit `newestFirst` for ascending batches; the CLI and
  agent history keep their behaviour. With `newestFirst: true`, batches start at
  the newest row and walk downward, and each batch stays chronological.
  `newestCreationTime` is an inclusive upper snapshot bound: the query uses the
  tighter of it and `endExclusive`, a tie keeps `endExclusive`, and it never
  widens a closed page. A `continueCursor` from a newest-first call must return
  with the same `newestFirst` and `newestCreationTime`, because Convex rejects a
  cursor from a different query or range.
- `conversation.listPreSessionMessages({ sessionId, chatroomId, endExclusive, paginationOpts, newestFirst?, newestCreationTime? })`
  → `{ page: Message[], isDone, continueCursor }`. The range starts at the chatroom
  start and ends at the first New Session marker, or at the chatroom end when the
  chatroom has no marker. The backend derives the end and clamps a supplied
  `endExclusive` with `narrowEndExclusive`, so a caller can narrow the range but
  never widen it. `join` and `progress` rows are excluded. `newestFirst` and
  `newestCreationTime` follow the same rules and tie rule as `listSessionMessages`.

The session queries are read-only and take the auth `sessionId` through
`SessionIdArg`. The selector argument is `selectedSessionMarkerId`, so it cannot be
confused with the auth session id.

Surviving message endpoints in `services/backend/convex/messages.ts`:

- `messages.sendMessage`
- `messages.handoff`
- `messages.notifyUser`
- `messages.listQueued`
- `messages.enqueueMessageAtFront`
- `messages.updateQueuedMessageEnvelope`
- `messages.updateQueuedMessageConversationMode` — Deprecated compatibility endpoint for older clients; mode does not select delivery templates.
- `messages.deleteUserMessageOrTask`
- `messages.updateUserMessageOrTask`
- `messages.claimMessage`
- `messages.getInitPrompt`
- `messages.getTaskDeliveryPrompt`
- `messages.getContextForRole`

## 10. Removed in this change

The following were removed because they are superseded by the page API or had no
production caller:

- Endpoints: `messages.send`, `messages.list`, `messages.getProgressForTask`,
  `messages.getLatestForRole`, `messages.getRolePrompt`,
  `messages.updateQueuedMessageStartInNewSession`, `messages.listBySenderRole`,
  `messages.getLastUserMessage`, `messages.listSinceMessage`.
- The whole `messageList` module: `getLatestMessages`, `subscribeNewMessages`,
  `listMessagesBefore`.
- Conversation endpoints: `conversation.getConversationAnchorNavigation`,
  `conversation.listConversationSlicePaginated`,
  `conversation.subscribeConversationSliceTail`.
- Index `chatroom_messages.by_chatroom_senderRole_createdAt`.
- The `INVALID_ANCHOR` error code, replaced by `INVALID_PAGE`.

The CLI replacements are listed in
[messages-cli-reference.md](./messages-cli-reference.md#5-old--new-command-map).

## 11. Retained for existing data (no migration)

This change does **not** migrate or delete existing rows. The following are kept
so stored documents still validate and existing data stays readable:

- The seven deprecated `chatroom_messages` fields: `classification`,
  `featureTitle`, `featureDescription`, `featureTechSpecs`, `enhancerJobId`,
  `visibleInAllTabOnly`, `attachedWorkflowIds`.
- The `chatroom_messageReadModels` and `chatroom_messageReadModelState` tables.
- The read-model `taskStatus` denormalized field.

Reason: Convex rejects a schema that no longer validates existing documents, and
deleting rows is a destructive operation outside this change. Retiring any of
them needs a separate, explicitly approved migration.

### Session context for message attachments

Primary delivery and `task read` expose each attached message's marker-derived session identifier.
They resolve the nearest valid marker at or before that message in its room.
A marker attachment resolves to itself. A pre-marker message has no session identifier or download command.
The attachment explains that it predates the first New Session marker.
Older payloads without session context state that context is unavailable.

The shared XML renderer supplies `messages download-complete` with the selected session, receiving room, and receiving role.
This separate command exports every timeline message without a total-message ceiling.
The existing `messages download` retains its 500 default, 5,000 maximum, and truncation disclosure.
Reported backend session counts remain capped at 5,000. This count cap does not limit complete downloads.

Session context adds no session table, stored message association, migration, or public backend endpoint.
`listTasks` and timeline subscriptions keep their existing attachment fields and read dependencies.
