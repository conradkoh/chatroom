# Feature: `chatroom messages` CLI reference

**Status:** Implemented
**Last Updated:** 2026-12-09

---

## Overview

The `messages` command group reads chatroom history by **conversation session** and
sends user messages. A conversation session starts at a New Session marker and runs
to the instant before the next marker; its id is the marker message's id. The
domain model is defined in [message-domain-and-pages.md](./message-domain-and-pages.md).

The commands are implemented in `packages/cli/src/commands/messages/` and
registered in `packages/cli/src/commands/agent-command-surface/register-agent-commands.ts`.

## 1. Command tree

```
Usage: chatroom messages [options] [command]

Read chatroom history by conversation session, and send user messages

Options:
  -h, --help          display help for command

Commands:
  sessions [options]  List conversation sessions: each starts at a New Session
                      marker
  download [options]  Download one conversation session as files for reading
                      and grep
  send [options]      Send a user message to a chatroom
  help [command]      display help for command
```

### `sessions`

```
Usage: chatroom messages sessions [options]

List conversation sessions: each starts at a New Session marker

Options:
  --chatroom-id <id>       Chatroom identifier
  --role <role>            Your role
  --session-id <messageId> Session to centre the window on, by its New Session
                           marker message id (default: latest session)
  --before <n>             Also include n sessions before the selected session
                           (default: 9, max 50)
  --after <n>              Also include n sessions after the selected session
                           (default: 0, max 50)
  -h, --help               display help for command
```

### `download`

```
Usage: chatroom messages download [options]

Download one conversation session as files for reading and grep

Options:
  --chatroom-id <id>       Chatroom identifier
  --role <role>            Your role
  --session-id <messageId> Session to download, by its New Session marker
                           message id (default: latest session)
  --max-messages <n>       Stop after n messages (default: 500, max: 5000)
  --output-dir <path>      Output directory (default:
                           .chatroom/downloads/sessions/<download-id>)
  -h, --help               display help for command
```

### `send`

```
Usage: chatroom messages send [options]

Send a user message to a chatroom

Options:
  --chatroom-id <id>    Chatroom identifier
  --content <text>      Message content
  --target-role <role>  Target role (defaults to team entry point)
  -h, --help            display help for command
```

## 2. Flag reference

| Flag             | Command                        | Default                                                                    | Max    |
| ---------------- | ------------------------------ | -------------------------------------------------------------------------- | ------ |
| `--chatroom-id`  | `sessions`, `download`, `send` | required                                                                   | —      |
| `--role`         | `sessions`, `download`         | required                                                                   | —      |
| `--session-id`   | `sessions`, `download`         | latest session                                                             | —      |
| `--before`       | `sessions`                     | `9`                                                                        | `50`   |
| `--after`        | `sessions`                     | `0`                                                                        | `50`   |
| `--max-messages` | `download`                     | `500`                                                                      | `5000` |
| `--output-dir`   | `download`                     | `.chatroom/downloads/sessions/<download-id>` (under the current directory) | —      |
| `--content`      | `send`                         | required                                                                   | —      |
| `--target-role`  | `send`                         | the chatroom's team entry point                                            | —      |

`--before` and `--after` are integers in `0..50`. Other values exit 1 with a
validation line naming the flag. `download --max-messages` must be a positive
integer; values above `5000` clamp to `5000`.

`--max-messages` keeps the **oldest** messages of the session: the download reads
in ascending order and stops at the cap. Raise the cap (up to `5000`) to read the
rest. A session larger than one full download reports the truncation; see
section 4.

## 3. `sessions` output contract

The output is stable; tests assert it.

```
🗂 Conversation sessions in chatroom <id> (<n> shown)
  <sessionId>  <ISO startedAt>  <preview, whitespace collapsed, ≤120 chars>  msgs=<n>  [latest]  [selected]
  ...
prev session: <sessionId|none>   next session: <sessionId|none>

💡 Download the latest session:  chatroom messages download --chatroom-id=<id> --role=<role>
💡 Download an older session:    chatroom messages download --chatroom-id=<id> --role=<role> --session-id=<sessionId>
```

- Rows are ascending by marker time; the last row is the newest session in the
  window.
- A session id is the New Session marker message id. Passing it to
  `download --session-id` resolves the same session.
- The preview is the marker content with whitespace collapsed and trimmed, capped
  at 120 characters.
- `msgs` is the number of timeline messages a full download of that session
  writes. `join` and `progress` rows are not counted. The command reads one
  count query per visible session, so one query never reads every visible row
  range. A count at the 5000 ceiling prints `msgs=5000+`.
- Tag order is `[latest]`, then `[selected]`. A session with no tag prints no
  suffix.
- `[latest]` marks the open latest session (`endExclusive === null`).
- `[selected]` marks the session the window was resolved from.
- `prev session` / `next session` are the sessions immediately outside the window.
  They are `none` at the oldest/latest boundary and when the window already covers
  every session.
- A chatroom with no timeline row at all prints
  `📭 No conversation sessions: this chatroom has no messages yet.` and exits 0.
- A chatroom with timeline rows but no New Session marker exits 1; see section 7.

## 4. `download` manifest

One file per message is written with `messageFilename`, whose prefix is
`SORT_KEY_MAX - _creationTime` padded to 13 digits (descending creation time),
followed by `<senderRole>-to-<targetRole|all>_<messageId>.md`. The content is the
`linear` serialization profile. `ls` lists files newest first, while
`manifest.json` lists messages oldest first.

The download writes one linear file per timeline message in the session, oldest
first. The `linear` header of the marker message ends with ` | new-session`. No
other file carries the tag. For example:

```
2026-12-09T00:00:00.000Z | user → planner | new-session
```

`manifest.json` has these keys:

| Key                  | Meaning                                                                           |
| -------------------- | --------------------------------------------------------------------------------- |
| `chatroomId`         | The chatroom.                                                                     |
| `downloadedAt`       | ISO timestamp of the download.                                                    |
| `format`             | Always `"linear"`.                                                                |
| `selection`          | `{ sessionId: string \| null }` as requested.                                     |
| `session`            | The downloaded session: `sessionId`, `startedAt`, `endExclusive`, `messageCount`. |
| `prevSessionId`      | Session before the downloaded one, or `null`.                                     |
| `nextSessionId`      | Session after the downloaded one, or `null`.                                      |
| `count`              | Messages written.                                                                 |
| `complete`           | `!truncated`.                                                                     |
| `truncated`          | `true` when `--max-messages` stopped the download early.                          |
| `oldestDownloadedAt` | ISO timestamp of the oldest message, or `null`.                                   |
| `newestDownloadedAt` | ISO timestamp of the newest message, or `null`.                                   |
| `messages`           | Per-message entries (below).                                                      |

Each `messages[]` entry:

| Key                | Meaning                                                               |
| ------------------ | --------------------------------------------------------------------- |
| `id`               | Message id.                                                           |
| `file`             | File name in the output directory.                                    |
| `createdAt`        | ISO timestamp.                                                        |
| `senderRole`       | Sender role.                                                          |
| `targetRole`       | Target role, or `null`.                                               |
| `senderAgent`      | Handoff sender snapshot, or absent.                                   |
| `startsNewSession` | `true` when the message carries the New Session marker; else `false`. |

The manifest carries no `pages`, `prevPageId`, `nextPageId` or per-message
`pageId`.

A truncated download keeps the oldest `--max-messages` rows, sets `complete:
false` and `truncated: true`, and prints the downloaded count and the session's
`messageCount`. The summary prints the absolute output directory, the session id,
the downloaded count, `complete`, `truncated`, `messageCount`, and the earlier and
later session ids when they exist.

## 5. Old → new command map

| Removed                                              | Replacement                                                                 |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `messages anchor`                                    | `messages sessions` (index with ids and previews), then `messages download` |
| `messages list --sender-role=user --limit=N`         | `messages sessions --before=<N-1>`                                          |
| `messages list --since-message-id=X`                 | `messages sessions --session-id=X` (X must be a New Session marker)         |
| `messages download --limit=N` (newest N)             | `messages download` (the whole latest session); cap with `--max-messages`   |
| `messages download --since-message-id=X`             | `messages download --session-id=X`                                          |
| `messages download --format=linear`                  | no flag (`format` is recorded in the manifest)                              |
| `messages pages`                                     | `messages sessions`                                                         |
| `messages download --page-id=X --before=B --after=A` | `messages download --session-id=<marker-id>`                                |
| `chatroom message send`                              | `chatroom messages send`                                                    |

## 6. Worked examples

The examples use placeholder ids: `jd7marker...` is a New Session marker message
id and `jd7chatroom...` is a chatroom id.

### List the default window

```bash
chatroom messages sessions --chatroom-id=jd7chatroom... --role=solo
```

Prints the latest session plus up to nine earlier sessions. A chatroom with three
markers shows three rows, and the newest row carries `[latest]`.

### Centre the window on a known session

```bash
chatroom messages sessions --chatroom-id=jd7chatroom... --role=solo \
  --session-id=jd7marker... --before=3 --after=2
```

### Download one whole session

```bash
chatroom messages download --chatroom-id=jd7chatroom... --role=solo \
  --session-id=jd7marker...
```

Writes one linear file per timeline message of that session, plus
`manifest.json`. The marker file alone carries ` | new-session`. In the manifest:

```json
{
  "format": "linear",
  "selection": { "sessionId": "jd7marker..." },
  "session": {
    "sessionId": "jd7marker...",
    "startedAt": "2026-12-09T03:00:00.000Z",
    "endExclusive": "2026-12-09T03:40:00.000Z",
    "messageCount": 42
  },
  "prevSessionId": "jd7earlierMarker...",
  "nextSessionId": "jd7laterMarker...",
  "count": 42,
  "complete": true,
  "truncated": false
}
```

## 7. Exit codes and error messages

All errors exit 1 and print one `❌` line (plus a follow-up command hint where
useful).

| Error tag                 | When                                                                      | Message (prefix)                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionNotFound`         | `--session-id` was deleted, never existed, or belongs to another chatroom | `❌ Conversation session not found: <id>. It was deleted or is not in this chatroom.` + `List sessions: ...`                                       |
| `NotASessionStart`        | `--session-id` exists in this chatroom but is not a New Session marker    | `❌ <id> does not start a conversation session: it is not a New Session marker, and earlier messages are not in a session.` + `List sessions: ...` |
| `NoNewSessionMarker`      | The chatroom has timeline messages but no New Session marker              | `❌ Conversation sessions are not available until the first New Session marker is recorded.`                                                       |
| `BackendWithoutSessions`  | The backend does not expose the conversation-session queries              | `❌ This backend does not support conversation sessions. Update the CLI and the backend to matching versions.`                                     |
| `InvalidSessionSelection` | `--before` or `--after` is not an integer in `0..50`                      | `❌ --before must be an integer from 0 to 50 (got "<value>")`                                                                                      |
| `QueryFailed`             | Any other backend query failure                                           | `❌ Error reading conversation sessions: <message>`                                                                                                |

Before the first marker, neither command offers a page or chatroom-start fallback
and no file is written. The CLI never retries the page queries against an older
backend.

`--max-messages` validation (in `index.ts`, before the command runs):

```
❌ --max-messages must be a positive integer
```

An empty chatroom is not an error: `sessions` and `download` print the empty-state
line and exit 0.

## Complete session downloads

Download every timeline message with an explicit session selection:

```bash
chatroom messages download-complete --chatroom-id=<id> --role=<role> --session-id=<marker-id> [--output-dir=<new-path>]
```

This command has no total-message ceiling. It does not accept `--max-messages`.
The bounded `download` command keeps its 500 default, 5,000 maximum, and truncation disclosure.

The complete command writes each page before it requests the next page.
It appends manifest entries to `manifest.json.partial`.
After pagination and session-boundary checks succeed, it renames that file to `manifest.json`.
Both `count` and `session.messageCount` report the actual exported count.
The final manifest reports `complete=true` and `truncated=false`.

Choose a new output directory. The command rejects existing paths without deleting their contents.
Failures report the incomplete directory and underlying error.
Keep partial files for inspection. Run the command again with a new directory.
The command does not resume partial downloads or retry automatically.

For open sessions, the command includes messages observed through the first terminal page response.
Later messages require another download. Continuous writes can extend the download.
Independent page reads do not provide a database snapshot. Edits are read during each page request.
A changed session boundary prevents final manifest publication. Run the command again with a new directory.
Document rows retain the existing pinned-excerpt policy.
