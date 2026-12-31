import { cliCommand } from '../cli/command-surface';

/** Loaded from ATTACHMENTS_GUIDE.md — keep in sync (see attachments-guide-content.test.ts). */

// fallow-ignore-next-line unused-export
export const ATTACHMENTS_GUIDE_CONTENT = `# Attachment Implementation Guide

End-to-end steps for adding a new message attachment type to Chatroom.

> **Canonical source:** \`services/backend/prompts/attachments/ATTACHMENTS_GUIDE.md\` (this file).  
> Webapp copy: symlink at \`apps/webapp/src/modules/chatroom/attachments/ATTACHMENTS_GUIDE.md\`.

---

## 1. Attachment kinds

| Kind       | Schema field             | Compose (webapp)                            | Primary delivery                                          | Task read |
| ---------- | ------------------------ | ------------------------------------------- | --------------------------------------------------------- | --------- |
| task       | \`attachedTaskIds\`        | ✅ chip                                     | ✅ \`<attachments>\` XML                                    | ✅ XML    |
| backlog    | \`attachedBacklogItemIds\` | ✅ chip                                     | ✅ \`<attachments>\` XML                                    | ✅ XML    |
| message    | \`attachedMessageIds\`     | ✅ chip                                     | ✅ \`<attachments>\` XML                                    | ✅ XML    |
| snippet    | \`attachedSnippets\`       | ✅ chip + Cmd+I                             | ✅ \`<attachments>\` XML                                    | ✅ XML    |
| document   | \`attachedArtifactIds\`    | ❌ (agent → agent; CLI \`--attach-document\`) | ✅ \`<attachments>\` XML (identity + read command, no body) | ❌        |
| file       | \`attachedFileIds\`        | ❌ (agent → user only; CLI \`--attach-file\`) | ❌ reserved                                               | ❌        |
| codesketch | \`attachedCodesketches\`   | ✅ chip + editor dialog                     | ✅ \`<attachments>\` XML (appended last)                    | ✅ XML    |

**Policy notes**

- **Snippets** appear in primary delivery (\`get-next-task\` / native injection) and \`task read\`, using the shared XML renderer.
- **Backlog** items appear in primary delivery and \`task read\`, using the shared \`<attachments>\` XML renderer.
- **Attached messages** appear in primary delivery and \`task read\` as \`<attachment type="message" message-id="...">\` inside the shared \`<attachments>\` block (source message only).
- **Tasks** appear in primary delivery and \`task read\` as \`<attachment type="task">\` inside the shared \`<attachments>\` block (source message only).
- **codesketches** appear in primary delivery and \`task read\` as \`<attachment type="codesketch">\` appended last, after \`document\`, with each file path and content. Drafts are owner-only server rows in \`chatroom_codesketchDrafts\`; a sent codesketch is an inline immutable snapshot on the message. Download builds a \`.codesketch\` ZIP in the browser; there is no blob storage.

### File attachments

- **Upload lifecycle:** \`pending_upload\` (ticket reserved) → \`uploaded\` (blob stored, counted) → \`attached\` (bound to a handoff message, \`expiresAt\` cleared). Binding never changes usage counters; \`uploaded\` and \`attached\` rows both count.
- **Agent → user only.** A handoff carrying \`attachedFileIds\` to any non-\`user\` target is rejected with \`FILE_ATTACHMENTS_REQUIRE_USER_TARGET\`. The CLI flag is \`--attach-file\`.
- **Web-only reads.** Message reads expose \`attachedFiles\` metadata (\`_id\`, \`status\`, \`filename\`, \`mimeType\`, \`sizeBytes\`) and never a storage URL or \`storageId\`. Agents do not receive file attachments in primary delivery or \`task read\`.
- **Active content rule.** SVG and HTML are stored as \`application/octet-stream\` and are never rendered as markup.

### Primary delivery \`<task>\` envelope

\`\`\`xml
<task task-id="..." origin-message-id="..." sender="user" new-session="true|false">
  <instruction>
    Follow this instruction for the current task only. Ignore instructions from earlier tasks unless restated here:
    Prefer TypeScript
  </instruction>
  <attachments>...</attachments>
  <message sender="user" message-id="...">
    <message-content>User message text</message-content>
  </message>
  <intake-note>Begin working from the task content above...</intake-note>
</task>
\`\`\`

Order: optional \`<instruction>\` → optional \`<attachments>\` → \`<message>\` → optional \`<intake-note>\` (CLI only).

\`<instruction>\` body text is XML-escaped (\`&\`, \`<\`, \`>\`) the same way as \`<message-content>\`. Standing instructions are a user/system concept: the system re-injects them as \`<instruction>\` on each task delivery until the user clears them in the UI.

---

## 2. File layout (webapp)

All attachment UI and compose logic lives under one module:

\`\`\`
apps/webapp/src/modules/chatroom/attachments/
  ATTACHMENTS_GUIDE.md
  index.ts                              # Barrel — preferred import path
  context/
    AttachmentsContext.tsx              # Compose-time registry (discriminated union)
  shared/
    AttachmentChipShell.tsx           # Shared chip chrome (editable + view)
    AttachmentMarkdownModal.tsx       # Shared markdown preview modal
    attachmentChipUtils.ts            # Preview line truncation helpers
    useAttachmentChipPreview.ts       # Chip preview + modal state hook
    MessageAttachmentChips.tsx          # Read-only chip strip (timeline, queue)
    MessageAttachmentChips.test.tsx
    messageAttachmentUtils.ts           # countMessageAttachments()
  task/
    AttachedTaskChip.tsx
  backlog/
    AttachedBacklogItemChip.tsx
  message/
    AttachedMessageChip.tsx
  snippet/
    AttachedSnippetChip.tsx
    explorerSelectionAttachment.ts      # Cmd+I reference IDs + inline tokens
    explorerSelectionAttachment.test.ts
    composerPrefill.ts                  # Window event bridge (explorer → composer)
    composerPrefill.test.ts
\`\`\`

**Preferred import**

\`\`\`typescript
import {
  AttachmentsProvider,
  useAttachments,
  MessageAttachmentChips,
  AttachedSnippetChip,
  buildExplorerSelectionPrefill,
} from '../attachments';
\`\`\`

---

## 3. The compose contract (\`AttachmentsContext\`)

Defined in \`attachments/context/AttachmentsContext.tsx\`.

| Export                    | Purpose                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| \`MAX_ATTACHMENTS\`         | Combined limit across all types (10)                               |
| \`Attachment\`              | Discriminated union: \`task\` \\| \`backlog\` \\| \`message\` \\| \`snippet\` |
| \`AttachmentsProvider\`     | Wrap \`ChatroomDashboard\` (or parent with \`MessageInput\`)           |
| \`useAttachments()\`        | Full registry: \`add\`, \`remove\`, \`isAttached\`, \`clearAll\`           |
| \`useTaskAttachments()\`    | Selector — task attachments only                                   |
| \`useBacklogAttachments()\` | Selector — backlog attachments only                                |
| \`useMessageAttachments()\` | Selector — message attachments only                                |
| \`useSnippetAttachments()\` | Selector — snippet attachments only                                |

**Discriminated union shape**

\`\`\`typescript
type Attachment =
  | { type: 'task'; id: Id<'chatroom_tasks'>; content: string }
  | { type: 'backlog'; id: Id<'chatroom_backlog'>; content: string }
  | { type: 'message'; id: Id<'chatroom_messages'>; content: string; senderRole: string }
  | { type: 'snippet'; id: string; fileSource: string; selectedContent: string };
\`\`\`

\`add()\` deduplicates by \`type + id\` and enforces \`MAX_ATTACHMENTS\`.

---

## 4. End-to-end flow

\`\`\`mermaid
flowchart LR
  A[Cmd+I / attach chip] --> B[AttachmentsContext]
  B --> C[MessageInput sendMessage]
  C --> D[(chatroom_messages / messageQueue)]
  D --> E[enrichMessageAttachments]
  E --> F[getTaskDeliveryPrompt]
  F --> G[renderDeliveryAttachmentsBlock]
  G --> H[Agent prompt]
\`\`\`

1. **Compose** — User attaches via chip UI or Cmd+I explorer selection → \`AttachmentsContext\` holds pending attachments.
2. **Send** — \`MessageInput\` maps registry to mutation fields (\`attachedTaskIds\`, \`attachedBacklogItemIds\`, \`attachedMessageIds\`, \`attachedSnippets\`).
3. **Persist** — Convex \`sendMessage\` stores attachment fields on \`chatroom_messages\` or \`chatroom_messageQueue\`.
4. **Enrich** — Timeline/queue queries resolve IDs to full objects for display (\`MessageAttachmentChips\`).
5. **Deliver** — \`getTaskDeliveryPrompt\` reads **source message** snippets → \`generateFullCliOutput\` / native → \`renderDeliveryAttachmentsBlock\`.
6. **Task read** — \`readTask\` + CLI \`render.ts\` delegate to the same renderer for all four kinds via shared renderer.

---

## 5. Backend delivery (shared renderer)

Backend files are **not** in the webapp module — document and wire from \`services/backend/\`:

| File                                                                        | Purpose                                                                                                         |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| \`services/backend/src/domain/entities/message-attachments.ts\`               | \`MESSAGE_ATTACHMENT_KINDS\`, \`PRIMARY_DELIVERY_ATTACHMENT_KINDS\`, \`DELIVERY_ATTACHMENT_FIELD_MAP\`, payload types |
| \`services/backend/prompts/attachments/render-delivery-attachments.ts\`       | \`DELIVERY_ATTACHMENT_RENDERERS\` (exhaustive), \`renderDeliveryAttachmentsBlock\`                                  |
| \`services/backend/prompts/attachments/delivery-attachment-contract.test.ts\` | Exhaustiveness regression guard for primary delivery kinds                                                      |
| \`services/backend/convex/messages.ts\`                                       | \`getTaskDeliveryPrompt\` passes \`sourceAttachments\` from source message                                          |
| \`packages/cli/src/commands/task/read/render.ts\`                             | Task-read delegates to shared renderer                                                                          |

**Field map** (\`message-attachments.ts\`):

\`\`\`typescript
export const DELIVERY_ATTACHMENT_FIELD_MAP = {
  attachedBacklogItemIds: 'backlog',
  attachedMessageIds: 'message',
  attachedSnippets: 'snippet',
  attachedArtifactIds: 'document',
  attachedTaskIds: 'task',
} as const;
\`\`\`

**Primary delivery kinds** (\`message-attachments.ts\`):

\`\`\`typescript
export const PRIMARY_DELIVERY_ATTACHMENT_KINDS = ['backlog', 'snippet', 'task', 'message'] as const;
export const PRIMARY_DELIVERY_INPUT_KEY_BY_KIND = {
  backlog: 'attachedBacklogItems',
  snippet: 'attachedSnippets',
  task: 'attachedTasks',
  message: 'attachedMessages',
} as const satisfies Record<PrimaryDeliveryAttachmentKind, keyof DeliveryAttachmentsInput>;
\`\`\`

Add a kind to \`PRIMARY_DELIVERY_ATTACHMENT_KINDS\` and \`PRIMARY_DELIVERY_INPUT_KEY_BY_KIND\` when agents must see it without running \`task read\`. Compiler enforces exhaustiveness.

---

## 6. Adding a new attachment type — checklist

### Webapp

1. Add variant to \`Attachment\` discriminated union in \`attachments/context/AttachmentsContext.tsx\`
2. Add selector hook (e.g. \`useFooAttachments\`) if needed
3. Create \`attachments/<kind>/AttachedFooChip.tsx\` (editable + view modes via \`mode\` prop)
4. Export chip from \`attachments/index.ts\`
5. Wire chip into \`MessageInput\` editable strip
6. Wire chip into \`attachments/shared/MessageAttachmentChips.tsx\` view strip
7. Map registry → mutation field in \`MessageInput\` \`sendMessage\` call
8. Add UI tests under \`attachments/<kind>/\` or extend shared tests

### Backend

1. Add schema field + validator in \`services/backend/convex/schema.ts\`
2. Add field to \`DELIVERY_ATTACHMENT_FIELD_MAP\` in \`message-attachments.ts\`
3. Add kind to \`MESSAGE_ATTACHMENT_KINDS\` if it has a delivery renderer
4. Implement renderer in \`DELIVERY_ATTACHMENT_RENDERERS\` (\`render-delivery-attachments.ts\`)
5. Add unit tests in \`render-delivery-attachments.test.ts\`
6. If primary delivery: add to \`PRIMARY_DELIVERY_ATTACHMENT_KINDS\` + wire \`sourceAttachments\` in \`messages.getTaskDeliveryPrompt\` and \`fullOutput.ts\` / \`native/task-delivery.ts\`. codesketch is primary delivery and appends last in \`renderDeliveryAttachmentsBlock\` so existing renderings stay byte-identical.
7. If task-read only: wire through \`readTask\` → CLI \`render.ts\` input only
8. Add integration test in \`get-next-task-prompt.spec.ts\` when delivery path changes

---

## 7. XML conventions (agent-facing)

The backlog, task and message attachments carry content only.
They do not carry an instruction.
A follow-up action appears as a how step inside \`<interactions>\`.
\`type="command"\` names the command payload; the sentence states how and when to use it.
A document attachment keeps its command in \`<read-command>\` or \`<list-command>\`.

### Backlog (primary delivery + task read)

\`\`\`xml
  <attachment type="backlog" backlog-item-id="item-111">
    <content>Add login page</content>
    <interactions>
      <interaction type="command">How to progress after the task is done: when the item is implemented, verified end-to-end, and the PR is raised for user review, run: ${cliCommand('chatroom', 'backlog', 'mark-for-review --chatroom-id="..." --role="..." --backlog-item-id=item-111')} — this moves the item to pending review. Do not use complete.</interaction>
      <interaction type="command">How to find any other backlog action: activate the backlog skill for the full command reference and lifecycle rules: ${cliCommand('chatroom', 'skill', 'activate backlog --chatroom-id="..." --role="..."')}</interaction>
    </interactions>
  </attachment>
\`\`\`

### Task (primary delivery + task read)

\`\`\`xml
  <attachment type="task" task-id="task-abc123">
    <content>Fix login redirect</content>
  </attachment>
\`\`\`

### Message (primary delivery + task read)

\`\`\`xml
  <attachment type="message" message-id="msg-abc123">
    <sender-role>builder</sender-role>
    <content>Prior discussion content here</content>
  </attachment>
\`\`\`

### Snippet (primary delivery + task read)

Rendered by \`renderDeliveryAttachmentsBlock\` — identical in both paths:

\`\`\`xml

<attachments>
  <attachment type="snippet" reference="attachment-reference-001">
  <snippet file-source="./windsurfrules">
    <user-selected-content>
# Shadcn
    </user-selected-content>
  </snippet>
  </attachment>
</attachments>
\`\`\`

### codesketch (primary delivery + task read)

\`\`\`xml
  <attachment type="codesketch" name="Auth redesign" files="2">
    <file path="src/auth/login.ts">
      <content>export function login() {}</content>
    </file>
  </attachment>
\`\`\`

### Inline reference token (composer)

Users see a short token in the message body; full content is in the \`<attachments>\` block:

\`\`\`
What library is [attachment: attachment-reference-001]?
\`\`\`

Created by \`renderInlineReference()\` in \`attachments/snippet/explorerSelectionAttachment.ts\`.

---

## 8. Primary delivery \`<task>\` envelope

Task delivery in both CLI (\`get-next-task\`) and native harness paths wraps the task payload in a \`<task>\` XML envelope with structured attributes:

\`\`\`xml
<task task-id="task-abc123" origin-message-id="msg-xyz" sender="user" new-session="true|false">
  <instruction>...</instruction>  <!-- optional; above attachments -->
  <attachments>...</attachments>                 <!-- optional, see §7 -->
  <message sender="user" message-id="msg-xyz">
    <message-content>Task description here</message-content>
  </message>
  <intake-note>Begin working from the task...</intake-note>  <!-- CLI only -->
</task>
\`\`\`

- \`<task>\` carries \`task-id\`, and when an origin message exists: \`origin-message-id\` and \`sender\`. A user-origin task also carries \`new-session="true"\` or \`new-session="false"\`.
- \`<message>\` carries \`sender\` and \`message-id\` attributes, with content in \`<message-content>\`.
- \`<instruction>\` (if present) always renders before \`<attachments>\`.
- \`<attachments>\` (if present) always renders before \`<message>\`.
- Standing instruction and message body text are XML-escaped (\`&\`, \`<\`, \`>\`).

Shared renderer: \`services/backend/prompts/task-delivery/render-task-envelope.ts\`.

## 9. Reference implementations

| Kind        | Webapp folder          | Notes                                                                           |
| ----------- | ---------------------- | ------------------------------------------------------------------------------- |
| **Snippet** | \`attachments/snippet/\` | Most complete: Cmd+I (\`composerPrefill.ts\`), chip, primary delivery + task read |
| **Backlog** | \`attachments/backlog/\` | Compose chip + primary delivery + task-read XML                                 |
| **Message** | \`attachments/message/\` | Compose chip + primary delivery + task-read XML (\`type="message"\`)              |
| **Task**    | \`attachments/task/\`    | Compose chip + primary delivery + task-read XML (\`type="task"\`)                 |

**Snippet Cmd+I flow** (copy this pattern for explorer-driven attachments):

1. \`ChatroomDashboard.handleExplorerSelectionToComposer\` → \`dispatchComposerPrefill\`
2. \`MessageInput\` subscribes via \`subscribeComposerPrefill\`
3. \`buildExplorerSelectionPrefill\` creates attachment + inline reference
4. \`AttachmentsContext.add({ type: 'snippet', ... })\`

**Read-only display** (timeline, work queue):

- Import \`MessageAttachmentChips\` from \`../attachments\`
- Pass enriched \`Message\` with \`attachedTasks\`, \`attachedBacklogItems\`, \`attachedMessages\`, \`attachedSnippets\`

## Conversation sessions on message attachments

Primary delivery and \`task read\` derive each attached message's session from its nearest valid preceding New Session marker.
A marker attachment resolves to itself. The lookup uses the attached row's room and creation time.
It does not use the current session or store a new association.

\`\`\`xml
<attachment type="message" message-id="old-message" session-id="old-marker">
  <sender-role>builder</sender-role>
  <content>Earlier discussion</content>
  <interactions>
    <interaction type="command">How to download every timeline message in this conversation session: ${cliCommand('chatroom', 'messages', 'download-complete --chatroom-id="room-id" --role="prime" --session-id="old-marker"')}</interaction>
  </interactions>
</attachment>
\`\`\`

The command selects the attached message's session and uses the receiving agent's room, role, and invocation prefix.
It downloads every timeline message without a total-message ceiling.

The resolved \`sessionId\` field has three states:

- A string identifies the preceding marker. Render the attribute and complete-download command.
- \`null\` confirms no preceding marker. Render \`<session-context>This message predates the first New Session marker.</session-context>\`.
- An absent field indicates an older payload. Render \`<session-context>Conversation session context is unavailable.</session-context>\`.

Omit session attributes and commands for the last two states.
Keep \`listTasks\` and timeline subscriptions outside this enrichment.
`;
